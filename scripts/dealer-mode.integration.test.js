'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {Pool}=require('pg');
const {createApp,schema}=require('../src/dealerMode/server');

const url=process.env.DEALER_BOT_TEST_DATABASE_URL;
test('dealer sign-off, protected CSV, shortage-only Portal delivery and webhook replay', {skip:!url}, async(t)=>{
  if(!new URL(url).pathname.startsWith('/dealer_bot_test_')) throw new Error('Use a disposable dealer_bot_test_* database');
  const pool=new Pool({connectionString:url});
  t.after(()=>pool.end());
  await pool.query(schema);
  const buyer='919000000009', dealer='919000000008', business='919000000007';
  const env={DEALER_BOT_PUBLIC_URL:'https://dealer.invalid',DEALER_BOT_PORTAL_URL:'https://portal.invalid',
    DEALER_BOT_PORTAL_KEY:'test',DEALER_BOT_ADMIN_PASSWORD:'test-admin-password',WA_PHONE_NUMBER_ID:'111',
    WA_APP_SECRET:'test-secret',WA_ACCESS_TOKEN:'test-token',DEALER_BOT_GRAPH_VERSION:'v1.0',
    DEALER_BOT_ALERT_TEMPLATE:'test-template'};
  const native=global.fetch, portal=[], whatsapp=[];
  global.fetch=async(url,options)=>{
    const path=String(url);
    if(path==='https://portal.invalid/api/v1/dealer-bot/profile')
      return Response.json({dealer_id:42,dealer_name:'Test dealer',whatsapp_number:business,approver_phone:dealer});
    if(path==='https://portal.invalid/api/v1/dealer-bot/orders'){
      portal.push(JSON.parse(options.body));return Response.json({status:'advance',reference:'DBOT-TEST',po_group_ids:['PO-GRP-TEST']});
    }
    if(path.startsWith('https://graph.facebook.com/')){
      whatsapp.push(JSON.parse(options.body));return Response.json({messages:[{id:'test'}]});
    }
    return native(url,options);
  };
  t.after(()=>{global.fetch=native;});
  const {app,worker,loadProfile}=createApp(env,pool);
  await loadProfile();
  const server=app.listen(0,'127.0.0.1');
  await new Promise((resolve)=>server.once('listening',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const admin={'Authorization':'Basic '+Buffer.from('dealer:'+env.DEALER_BOT_ADMIN_PASSWORD).toString('base64'),
    'Content-Type':'application/json','X-Dealer-Console':'1'};
  const post=(path,data)=>native(base+path,{method:'POST',headers:admin,body:JSON.stringify(data)});
  const turn=async(from,id,body)=>{
    const raw=JSON.stringify({entry:[{changes:[{value:{metadata:{phone_number_id:'111',display_phone_number:business},
      messages:[{id,from,timestamp:String(Math.floor(Date.now()/1000)),type:'text',text:{body}}]}}]}]});
    const r=await native(base+'/webhook',{method:'POST',headers:{'Content-Type':'application/json',
      'X-Hub-Signature-256':'sha256='+createHmac('sha256',env.WA_APP_SECRET).update(raw).digest('hex')},body:raw});
    assert.equal(r.status,200);
  };
  assert.equal((await native(base+'/admin/state')).status,401);
  assert.equal((await post('/admin/onboard',{phone:business})).status,200);
  await turn(buyer,'one','ORDER Customer Name\n00123,10');
  await turn(buyer,'blocked','CONFIRM');
  assert.equal((await pool.query("SELECT state FROM dealer_bot.orders")).rows[0].state,'draft');
  assert.equal((await post('/admin/stock',{csv:'part_no,available_qty\n00123,6'})).status,200);
  await turn(buyer,'two','CONFIRM');
  const o=(await pool.query('SELECT id,state FROM dealer_bot.orders')).rows[0];
  assert.equal(o.state,'awaiting_dealer');
  await turn(buyer,'unapproved','APPROVE '+o.id);
  assert.equal((await pool.query('SELECT approved_at FROM dealer_bot.orders')).rows[0].approved_at,null);
  await turn(dealer,'three','APPROVE '+o.id);
  await turn(dealer,'three','APPROVE '+o.id);
  for(let i=0;i<16;i++) await worker();
  assert.equal(portal.length,1);
  assert.deepEqual(portal[0].lines,[{part_no:'00123',requested_qty:10,dealer_qty:6}]);
  assert.equal(portal[0].customer_name,undefined);
  const notification=whatsapp.find(m=>m.to===dealer && m.text?.body.includes('/orders/csv/'));
  const link=notification.text.body.match(/\/orders\/csv\/[A-Za-z0-9_-]+/)[0];
  assert.equal((await native(base+link)).status,200);
  assert.match(await (await native(base+link)).text(),/"00123",10,"Customer Name"/);
  assert.equal((await native(base+'/orders/csv/wrong')).status,404);
  assert.equal((await pool.query('SELECT state FROM dealer_bot.orders')).rows[0].state,'advance');
});
