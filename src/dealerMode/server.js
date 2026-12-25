'use strict';
const express = require('express');
const { Pool } = require('pg');
const { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const path = require('node:path');
const { phone, stockCsv, orderLines, split, csv, fresh, day } = require('./domain');

const schema = `
CREATE SCHEMA IF NOT EXISTS dealer_bot;
CREATE TABLE IF NOT EXISTS dealer_bot.profile (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  dealer_id int NOT NULL, business_phone text NOT NULL, phone_number_id text NOT NULL
);
CREATE TABLE IF NOT EXISTS dealer_bot.stock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  captured_at timestamptz NOT NULL, quantities jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS dealer_bot.orders (
  id uuid PRIMARY KEY, phone text NOT NULL, customer_name text NOT NULL, lines jsonb NOT NULL,
  state text NOT NULL DEFAULT 'draft', proposed jsonb, approved_at timestamptz,
  approval_snapshot_at timestamptz, result jsonb, download_hash text UNIQUE,
  download_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dealer_bot_one_draft ON dealer_bot.orders(phone) WHERE state='draft';
CREATE TABLE IF NOT EXISTS dealer_bot.webhook_seen (message_id text PRIMARY KEY);
CREATE TABLE IF NOT EXISTS dealer_bot.contacts (phone text PRIMARY KEY, last_inbound timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS dealer_bot.jobs (
  id bigserial PRIMARY KEY, kind text NOT NULL, message jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(), result text
);
`;

function settings(env=process.env) {
  const names=['DEALER_BOT_DATABASE_URL','DEALER_BOT_PUBLIC_URL','DEALER_BOT_ADMIN_PASSWORD',
    'DEALER_BOT_PORTAL_URL','DEALER_BOT_PORTAL_KEY','WA_PHONE_NUMBER_ID','WA_ACCESS_TOKEN',
    'WA_APP_SECRET','DEALER_BOT_WEBHOOK_TOKEN','DEALER_BOT_GRAPH_VERSION'];
  for (const name of names) if (!env[name]) throw new Error(name+' is required');
  if (env.DEALER_BOT_ADMIN_PASSWORD.length<16) throw new Error('Use at least 16 characters for the console password');
  for (const name of ['DEALER_BOT_PUBLIC_URL','DEALER_BOT_PORTAL_URL'])
    if (new URL(env[name]).protocol!=='https:') throw new Error(name+' must use HTTPS');
  if (!/^v\d+\.\d+$/.test(env.DEALER_BOT_GRAPH_VERSION) || !/^\d+$/.test(env.WA_PHONE_NUMBER_ID))
    throw new Error('Invalid WhatsApp Graph version or phone number ID');
  return env;
}
const digest=(v)=>createHash('sha256').update(v).digest('hex');
function equal(a,b) { return timingSafeEqual(Buffer.from(digest(String(a||'')),'hex'),Buffer.from(digest(String(b||'')),'hex')); }
function authentic(raw,signature,secret) {
  if (!secret || !Buffer.isBuffer(raw)) return false;
  return equal(signature,'sha256='+createHmac('sha256',secret).update(raw).digest('hex'));
}
function uuid(value) { return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(value||'')); }
class UserError extends Error {}

function createApp(env,pool) {
  const app=express();
  app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'"});next();});
  const publicUrl=env.DEALER_BOT_PUBLIC_URL.replace(/\/$/,'');
  const portalUrl=env.DEALER_BOT_PORTAL_URL.replace(/\/$/,'')+'/api/v1/dealer-bot';
  const portalHeaders={'X-Dealer-Bot-Key':env.DEALER_BOT_PORTAL_KEY,'Content-Type':'application/json',
    ...(env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET ?
      {'CF-Access-Client-Id':env.CF_ACCESS_CLIENT_ID,'CF-Access-Client-Secret':env.CF_ACCESS_CLIENT_SECRET}:{})};
  const json=express.json({limit:'3mb'});
  const route=(fn)=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
  let profile;
  const db=(q,p)=>pool.query(q,p);
  const key=(body)=>JSON.stringify(body);
  const enqueue=(c,kind,message)=>c.query('INSERT INTO dealer_bot.jobs(kind,message) VALUES ($1,$2::jsonb)',[kind,key(message)]);
  const say=(c,to,body)=>enqueue(c,'message',{to,body});
  const tx=async(fn)=>{
    const c=await pool.connect();
    try {
      await c.query('BEGIN');
      // Only this dedicated database and only the dealer's local inventory/carts.
      await c.query('SELECT pg_advisory_xact_lock(806325,1)');
      const result=await fn(c);
      await c.query('COMMIT');
      return result;
    } catch(e) {await c.query('ROLLBACK');throw e;} finally {c.release();}
  };
  async function loadProfile() {
    const resp=await fetch(portalUrl+'/profile',{headers:portalHeaders,signal:AbortSignal.timeout(12000)});
    if(!resp.ok) throw new UserError('Could not verify the Dealer Portal binding ('+resp.status+')');
    const p=await resp.json();
    phone(p.whatsapp_number);
    phone(p.approver_phone);
    if(!p.dealer_id || p.whatsapp_number===p.approver_phone) throw new UserError('The dealer recipient must be different from the bot number');
    const {rows:[bound]}=await db('SELECT * FROM dealer_bot.profile');
    if (bound && (bound.dealer_id!==p.dealer_id || bound.business_phone!==p.whatsapp_number ||
      bound.phone_number_id!==env.WA_PHONE_NUMBER_ID)) throw new UserError('Use a separate database for a different dealer number');
    profile=p;
    return p;
  }
  async function stockContext(c) {
    const {rows:[snapshot]}=await c.query('SELECT captured_at,quantities FROM dealer_bot.stock');
    if (!snapshot || !fresh(snapshot.captured_at)) return null;
    const {rows}=await c.query(`SELECT part->>'part_no' code, sum((part->>'dealer_qty')::integer) qty
      FROM dealer_bot.orders o CROSS JOIN LATERAL jsonb_array_elements(o.lines) part
      WHERE o.approved_at >= $1 GROUP BY 1`,[snapshot.captured_at]);
    return {snapshot,used:Object.fromEntries(rows.map((r)=>[r.code,Number(r.qty)]))};
  }
  function proposedLines(o,context,override) {
    if(!context) throw new UserError('Daily stock is missing or older than 24 hours. Upload a fresh stock CSV.');
    try {return split(o.lines,context.snapshot.quantities,context.used,override);}
    catch(e) {throw new UserError(e.message);}
  }
  function fullReview(o,lines) {
    return ['Dealer order '+o.id+' - '+o.customer_name,
      ...lines.map((l)=>l.part_no+': requested '+l.requested_qty+', dealer '+l.dealer_qty+', Cartrends '+(l.requested_qty-l.dealer_qty)),
      'Reply APPROVE '+o.id+' to accept this split.'].join('\n');
  }
  function reviewText(o,lines) {
    const summary=fullReview(o,lines);
    return summary.length<=850 ? summary : 'Order '+o.id+' is awaiting your review in the dealer console: '+publicUrl;
  }
  async function approve(c,id,override) {
    if(!uuid(id)) throw new UserError('Invalid order ID');
    const {rows:[o]}=await c.query('SELECT * FROM dealer_bot.orders WHERE id=$1 FOR UPDATE',[id]);
    if(!o || o.state!=='awaiting_dealer') throw new UserError('Order is not awaiting dealer approval');
    if(override && (Array.isArray(override) || typeof override!=='object' ||
        Object.keys(override).some((p)=>!o.lines.some((l)=>l.part_no===p))))
      throw new UserError('Review quantities must match the parts in this order');
    const context=await stockContext(c);
    const calculated=proposedLines(o,context,override);
    if (!override && (!o.proposed || JSON.stringify(calculated.map(l=>[l.part_no,l.dealer_qty]))!==
        JSON.stringify(o.proposed.map(l=>[l.part_no,l.dealer_qty])))) {
      await c.query('UPDATE dealer_bot.orders SET proposed=$2::jsonb WHERE id=$1',[id,key(calculated)]);
      await say(c,profile.approver_phone,'Availability changed. Please review again.\n'+reviewText(o,calculated));
      return {status:'review_again'};
    }
    if(!override && fullReview(o,calculated).length>850) {
      // The notification template may carry only a shortened summary. Do not
      // accept a blind WhatsApp approval for a split that may not have fit.
      throw new UserError('Review and approve this order in the dealer console: '+publicUrl);
    }
    const approvedAt=new Date();
    const dl=randomBytes(32).toString('base64url');
    const shortage=calculated.some((l)=>l.requested_qty>l.dealer_qty);
    await c.query(`UPDATE dealer_bot.orders SET lines=$2::jsonb,state=$3,approved_at=$4,approval_snapshot_at=$5,
                  download_hash=$6,download_until=$7,updated_at=now() WHERE id=$1`,
      [id,key(calculated),shortage?'pending_portal':'dealer_stock',approvedAt,context.snapshot.captured_at,digest(dl),new Date(+approvedAt+day)]);
    await say(c,profile.approver_phone,'Order '+id+' approved. Download the order CSV: '+publicUrl+'/orders/csv/'+dl);
    await say(c,o.phone,shortage?'Dealer approved your order. Cartrends availability is being confirmed.'
      :'Dealer confirmed your order: '+id);
    if(shortage) await enqueue(c,'portal',{external_order_id:id,approved_by:profile.approver_phone,approved_at:approvedAt,
      snapshot_at:context.snapshot.captured_at,lines:calculated});
    return {status:shortage?'pending_portal':'dealer_stock'};
  }
  async function message(c,m) {
    const from=phone(m.from);
    const body=String(m.text?.body || '').trim();
    if(!body) return;
    const command=body.match(/^APPROVE\s+([0-9a-f-]+)$/i);
    if(command) {
      if(from!==profile.approver_phone) return;
      try {await approve(c,command[1]);}
      catch(e) {if(!(e instanceof UserError)) throw e;await say(c,from,e.message);}
      return;
    }
    if(/^CONFIRM$/i.test(body)) {
      const {rows:[draft]}=await c.query("SELECT * FROM dealer_bot.orders WHERE phone=$1 AND state='draft'",[from]);
      if(!draft) {await say(c,from,'No open draft. Start with ORDER followed by your name and part lines.');return;}
      const context=await stockContext(c);
      if(!context) {await say(c,from,'Your draft is saved. The dealer must update today’s stock before you can confirm.');return;}
      const lines=proposedLines(draft,context);
      await c.query("UPDATE dealer_bot.orders SET state='awaiting_dealer',proposed=$2::jsonb,updated_at=now() WHERE id=$1",[draft.id,key(lines)]);
      await say(c,profile.approver_phone,reviewText(draft,lines));
      await say(c,from,'Order '+draft.id+' is awaiting dealer approval.');
      return;
    }
    if(/^CANCEL$/i.test(body)) {
      await c.query("UPDATE dealer_bot.orders SET state='cancelled',updated_at=now() WHERE phone=$1 AND state='draft'",[from]);
      await say(c,from,'Any open draft has been cancelled. Contact the dealer for confirmed orders.');
      return;
    }
    const order=body.match(/^ORDER[ \t]+([^\r\n]{1,100})(?:\r?\n)([\s\S]+)$/i);
    if(!order) {await say(c,from,'Send ORDER Your name on the first line, then one PART NO,QUANTITY per line. Reply CONFIRM to submit for review.');return;}
    let lines;
    try {lines=orderLines(order[2]);} catch(e) {await say(c,from,e.message);return;}
    const customer=order[1].trim();
    if(!customer) {await say(c,from,'Please include your name after ORDER.');return;}
    await c.query(`INSERT INTO dealer_bot.orders(id,phone,customer_name,lines) VALUES($1,$2,$3,$4::jsonb)
      ON CONFLICT (phone) WHERE state='draft' DO UPDATE SET customer_name=excluded.customer_name,lines=excluded.lines,updated_at=now()`,
      [randomUUID(),from,customer,key(lines)]);
    await say(c,from,'Draft for '+customer+'\n'+lines.map((l)=>l.part_no+': '+l.requested_qty).join('\n')+'\nReply CONFIRM or resend the full list to replace it.');
  }
  app.get('/healthz',(_q,res)=>res.json({status:'ok',dealerMode:true}));
  app.get('/webhook',(req,res)=>{
    if(req.query['hub.mode']==='subscribe' && equal(req.query['hub.verify_token'],env.DEALER_BOT_WEBHOOK_TOKEN))
      res.type('text/plain').send(String(req.query['hub.challenge']||''));
    else res.sendStatus(403);
  });
  app.post('/webhook',express.raw({type:'application/json',limit:'1mb'}),route(async(req,res)=>{
    if(!authentic(req.body,req.get('X-Hub-Signature-256'),env.WA_APP_SECRET)) return res.sendStatus(403);
    let payload;
    try {payload=JSON.parse(req.body.toString('utf8'));} catch {return res.sendStatus(400);}
    if(!profile) return res.sendStatus(503);
    for(const entry of payload.entry||[]) for(const change of entry.changes||[]) {
      const value=change.value||{};
      if(String(value.metadata?.phone_number_id)!==env.WA_PHONE_NUMBER_ID || !value.metadata?.display_phone_number ||
         String(value.metadata.display_phone_number).replace(/\D/g,'')!==profile.whatsapp_number) continue;
      for(const m of value.messages||[]) {
        if(!m.id || !m.from || m.type!=='text' || m.group_id || m.group || m.context?.group_id) continue;
        let from;try {from=phone(m.from);}catch {continue;}
        await tx(async(c)=>{
          const claimed=await c.query('INSERT INTO dealer_bot.webhook_seen VALUES ($1) ON CONFLICT DO NOTHING RETURNING message_id',[m.id]);
          if(!claimed.rowCount) return;
          const sentAt=new Date(Math.min(Date.now(),Number(m.timestamp)*1000||Date.now()));
          await c.query(`INSERT INTO dealer_bot.contacts VALUES ($1,$2) ON CONFLICT(phone)
                         DO UPDATE SET last_inbound=GREATEST(dealer_bot.contacts.last_inbound,excluded.last_inbound)`,[from,sentAt]);
          const {rowCount:onboarded}=await c.query('SELECT 1 FROM dealer_bot.profile');
          if(onboarded) await message(c,m);
        });
      }
    }
    res.sendStatus(200);
  }));
  app.get('/orders/csv/:token',route(async(req,res)=>{
    if(!/^[A-Za-z0-9_-]{43}$/.test(req.params.token)) return res.sendStatus(404);
    const {rows:[o]}=await db('SELECT * FROM dealer_bot.orders WHERE download_hash=$1 AND download_until>now()',[digest(req.params.token)]);
    if(!o) return res.sendStatus(404);
    res.type('text/csv').attachment('order-'+o.id+'.csv').send(csv(o));
  }));
  function admin(req,res,next) {
    const supplied=String(req.get('authorization')||'');
    const expected='Basic '+Buffer.from((env.DEALER_BOT_ADMIN_USER||'dealer')+':'+env.DEALER_BOT_ADMIN_PASSWORD).toString('base64');
    if(!equal(supplied,expected)) {res.set('WWW-Authenticate','Basic realm="Dealer orders"');return res.sendStatus(401);}
    if(req.method!=='GET' && req.get('X-Dealer-Console')!=='1') return res.sendStatus(403);
    next();
  }
  app.get('/',admin,(_q,res)=>res.sendFile(path.join(__dirname,'console.html')));
  app.get('/console.js',admin,(_q,res)=>res.sendFile(path.join(__dirname,'console.js')));
  app.get('/console.css',admin,(_q,res)=>res.sendFile(path.join(__dirname,'console.css')));
  app.get('/admin/state',admin,route(async(_q,res)=>{
    const {rows:[bound]}=await db('SELECT business_phone FROM dealer_bot.profile');
    const {rows:[stock]}=await db('SELECT captured_at FROM dealer_bot.stock');
    const {rows:orders}=await db(`SELECT id,customer_name,state,lines,proposed,result,approved_at
                    FROM dealer_bot.orders WHERE state NOT IN ('draft','cancelled') ORDER BY updated_at DESC LIMIT 100`);
    const {rows:failed}=await db("SELECT kind,result,count(*) AS total FROM dealer_bot.jobs WHERE state='failed' GROUP BY kind,result LIMIT 15");
    res.json({dealer:profile?.dealer_name,phone:bound?.business_phone,capturedAt:stock?.captured_at||null,
              fresh:stock ? fresh(stock.captured_at) : false,orders,failed});
  }));
  app.post('/admin/onboard',admin,json,route(async(req,res)=>{
    const p=await loadProfile();
    let supplied;try {supplied=phone(req.body.phone);}catch(e) {throw new UserError(e.message);}
    if(supplied!==p.whatsapp_number) throw new UserError('This number does not match the Portal binding');
    await tx(async(c)=>{
      await c.query('INSERT INTO dealer_bot.profile(dealer_id,business_phone,phone_number_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [p.dealer_id,p.whatsapp_number,env.WA_PHONE_NUMBER_ID]);
    });
    res.json({ok:true});
  }));
  app.post('/admin/stock',admin,json,route(async(req,res)=>{
    if(typeof req.body.csv!=='string') throw new UserError('Select a stock CSV');
    let stock;try {stock=stockCsv(req.body.csv);}catch(e) {throw new UserError(e.message);}
    await tx(async(c)=>{
      if(!(await c.query('SELECT 1 FROM dealer_bot.profile')).rowCount) throw new UserError('Onboard the dealer number first');
      await c.query(`INSERT INTO dealer_bot.stock(singleton,captured_at,quantities) VALUES(true,$1,$2::jsonb)
          ON CONFLICT(singleton) DO UPDATE SET captured_at=excluded.captured_at,quantities=excluded.quantities`,[new Date(),key(stock)]);
    });
    res.json({parts:Object.keys(stock).length});
  }));
  app.post('/admin/orders/:id/approve',admin,json,route(async(req,res)=>{
    res.json(await tx((c)=>approve(c,req.params.id,req.body.quantities||null)));
  }));
  app.post('/admin/orders/:id/refresh',admin,json,route(async(req,res)=>{
    if(!uuid(req.params.id)) throw new UserError('Invalid order ID');
    await tx(async(c)=>{
      const {rows:[o]}=await c.query("SELECT * FROM dealer_bot.orders WHERE id=$1 AND state='awaiting_dealer'",[req.params.id]);
      if(!o) throw new UserError('Order does not need approval');
      const lines=proposedLines(o,await stockContext(c));
      await c.query('UPDATE dealer_bot.orders SET proposed=$2::jsonb WHERE id=$1',[o.id,key(lines)]);
    });
    res.json({ok:true});
  }));
  app.get('/admin/orders/:id/csv',admin,route(async(req,res)=>{
    if(!uuid(req.params.id)) return res.sendStatus(404);
    const {rows:[o]}=await db('SELECT * FROM dealer_bot.orders WHERE id=$1 AND approved_at IS NOT NULL',[req.params.id]);
    if(!o) return res.sendStatus(404);
    res.type('text/csv').attachment('order-'+o.id+'.csv').send(csv(o));
  }));
  app.use((err,_req,res,_next)=>{
    if(err instanceof UserError) return res.status(409).json({error:err.message});
    if(err.status===400||err.status===413) return res.status(err.status).json({error:'Invalid request body'});
    console.error('Dealer mode request error:',err.code||err.name);
    res.status(500).json({error:'Dealer service error; check the console and logs'});
  });
  async function dispatch(job) {
    const m=job.message;
    if(job.kind==='message') {
      const {rows:[contact]}=await db('SELECT last_inbound FROM dealer_bot.contacts WHERE phone=$1',[m.to]);
      const open=contact && fresh(contact.last_inbound);
      const template=env.DEALER_BOT_ALERT_TEMPLATE;
      if(!open && !template) throw new Error('WhatsApp window closed: approved utility template required');
      const content=open ? {type:'text',text:{body:m.body.slice(0,4000)}} : {type:'template',template:{
        name:template,language:{code:env.DEALER_BOT_ALERT_LANGUAGE||'en'},
        components:[{type:'body',parameters:[{type:'text',text:m.body.replace(/\s+/g,' ').slice(0,900)}]}]}};
      const response=await fetch('https://graph.facebook.com/'+env.DEALER_BOT_GRAPH_VERSION+'/'+env.WA_PHONE_NUMBER_ID+'/messages',
        {method:'POST',headers:{Authorization:'Bearer '+env.WA_ACCESS_TOKEN,'Content-Type':'application/json'},
          body:key({messaging_product:'whatsapp',to:m.to,...content}),signal:AbortSignal.timeout(20000)});
      if(!response.ok) throw new Error('WhatsApp refused delivery (HTTP '+response.status+')');
      await db("UPDATE dealer_bot.jobs SET state='sent' WHERE id=$1",[job.id]);
      return;
    }
    const response=await fetch(portalUrl+'/orders',{method:'POST',headers:portalHeaders,
      body:key(m),signal:AbortSignal.timeout(180000)});
    if(response.status>=500 || response.status===429) throw new Error('Portal temporarily unavailable ('+response.status+')');
    const value=await response.json();
    if(value.status==='processing') {
      if(job.attempts>=8) throw new Error('Portal still processing; verify the reference in Dealer Portal');
      await db("UPDATE dealer_bot.jobs SET state='pending', available_at=now()+interval '45 seconds' WHERE id=$1",[job.id]);return;
    }
    const status=response.ok && ['placed','advance'].includes(value.status)?value.status:'review';
    await tx(async(c)=>{
      const {rows:[order]}=await c.query("UPDATE dealer_bot.orders SET state=$2,result=$3::jsonb,updated_at=now() WHERE id=$1 RETURNING phone",[m.external_order_id,status,key(value)]);
      await c.query("UPDATE dealer_bot.jobs SET state='sent' WHERE id=$1",[job.id]);
      await say(c,profile.approver_phone,'Cartrends order '+m.external_order_id+': '+status+
        (value.reference?' ('+value.reference+')':'')+(value.po_group_ids?.length?' PO-GRP '+value.po_group_ids.join(', '):''));
      if(order && status!=='review') await say(c,order.phone,
        status==='advance'?'Your dealer confirmed the order. Some parts are on advance order; contact the dealer for timing.':
        'Your dealer confirmed the order. The remaining parts have been ordered from Cartrends.');
    });
  }
  let busy=false;
  async function worker() {
    if(busy||!profile) return;
    busy=true;
    try {
      // A Portal request can be safely replayed by reference. Do not replay an
      // ambiguous WhatsApp write after a process crash.
      await db(`UPDATE dealer_bot.jobs SET state=CASE WHEN kind='portal' THEN 'pending' ELSE 'failed' END,
        result='Previous attempt interrupted; review delivery' WHERE state='running' AND available_at<now()`);
      const {rows:[job]}=await db(`UPDATE dealer_bot.jobs SET state='running',attempts=attempts+1,
        available_at=now()+interval '5 minutes' WHERE id=(SELECT id FROM dealer_bot.jobs
          WHERE state='pending' AND available_at<=now() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING *`);
      if(!job) return;
      try {await dispatch(job);} catch(e) {
        if(job.kind==='portal' && job.attempts<8) {
          await db("UPDATE dealer_bot.jobs SET state='pending',available_at=now()+interval '45 seconds' WHERE id=$1",[job.id]);
        } else {
          await tx(async(c)=>{
            await c.query("UPDATE dealer_bot.jobs SET state='failed',result=$2 WHERE id=$1",[job.id,e.message.slice(0,160)]);
            if(job.kind==='portal') await c.query("UPDATE dealer_bot.orders SET state='review',result=$2::jsonb WHERE id=$1",
              [job.message.external_order_id,key({reason:'Portal status uncertain. Reconcile the existing reference.'})]);
          });
        }
      }
    } catch(e) {console.error('Dealer bot worker error:',e.code||e.name);} finally {busy=false;}
  }
  return {app,worker,loadProfile};
}

async function start() {
  const env=settings();
  const pool=new Pool({connectionString:env.DEALER_BOT_DATABASE_URL,max:6});
  try {
    await pool.query(schema);
    const {app,worker,loadProfile}=createApp(env,pool);
    await loadProfile();
    app.listen(Number(env.DEALER_BOT_PORT||3020),env.DEALER_BOT_HOST||'127.0.0.1',
      ()=>console.log('Dealer ordering service listening'));
    setInterval(worker,750);
  } catch(e) {await pool.end();throw e;}
}

module.exports={settings,authentic,createApp,start,schema};
