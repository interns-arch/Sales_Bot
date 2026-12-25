'use strict';
const el=(id)=>document.getElementById(id);
const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const when=(value)=>value?new Date(value).toLocaleString():'No stock upload';
async function api(url,body) {
  const r=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Dealer-Console':'1'},body:JSON.stringify(body)});
  const result=await r.json();
  if(!r.ok) throw new Error(result.error||'Request failed');
  return result;
}
async function action(button,fn) {
  button.disabled=true;el('notice').className='';el('notice').textContent='';
  try {el('notice').textContent=await fn()||'';await load();}
  catch(e) {el('notice').textContent=e.message;el('notice').className='error';}
  finally {button.disabled=false;}
}
function orderRow(order) {
  const box=node('details'),summary=node('summary');
  summary.append(node('span',order.customer_name+' '),Object.assign(node('span',order.state.replaceAll('_',' ')),{className:'tag'}));
  box.append(summary,node('small',order.id));
  const tab=node('table'),head=node('tr');
  for(const t of ['Part no','Requested','Dealer qty']) head.append(node('th',t));
  const header=node('thead'),body=node('tbody');header.append(head);tab.append(header,body);
  const inputs=[];
  for(const l of order.proposed && !order.approved_at?order.proposed:order.lines){
    const row=node('tr'),local=node('td');
    row.append(node('td',l.part_no),node('td',l.requested_qty),local);
    if(order.state==='awaiting_dealer' && order.proposed){
      const input=Object.assign(node('input'),{type:'number',min:0,max:l.dealer_qty,value:l.dealer_qty,step:1,required:true});
      input.setAttribute('aria-label','Dealer quantity for '+l.part_no);local.append(input);inputs.push([l.part_no,input]);
    } else local.textContent=l.dealer_qty??'-';
    body.append(row);
  }
  box.append(tab);
  const actions=Object.assign(node('div'),{className:'actions'});
  if(order.state==='awaiting_dealer'){
    const refresh=node('button','Refresh split');refresh.onclick=()=>action(refresh,async()=>{
      await api('/admin/orders/'+order.id+'/refresh',{});return 'Split refreshed.';
    });actions.append(refresh);
    const approve=node('button','Approve split');approve.disabled=!order.proposed;
    approve.onclick=()=>{
      if(inputs.some(([,input])=>!input.reportValidity())) return;
      void action(approve,async()=>{
        await api('/admin/orders/'+order.id+'/approve',{quantities:Object.fromEntries(inputs.map(([part,input])=>[part,Number(input.value)]))});
        return 'Order approved.';
      });
    };actions.append(approve);
  }
  if(order.approved_at) actions.append(Object.assign(node('a','Download CSV'),{href:'/admin/orders/'+order.id+'/csv'}));
  if(order.result){
    actions.append(node('span',[order.result.reference,order.result.sales_order_id&&'SO '+order.result.sales_order_id,
      order.result.advance_order_id&&'Advance '+order.result.advance_order_id,...(order.result.po_group_ids||[]),
      order.result.reason].filter(Boolean).join(' | ')));
  }
  box.append(actions);return box;
}
async function load(){
  const data=await api('/admin/state');
  el('dealer').textContent=data.dealer||'Dealer';
  el('onboard').hidden=Boolean(data.phone);
  el('stock-status').textContent=(data.fresh?'Fresh: ':'Stock required: ')+when(data.capturedAt);
  el('orders').replaceChildren(...(data.orders.length?data.orders.map(orderRow):[node('p','No orders awaiting review.')]));
  el('delivery-issues').hidden=!data.failed.length;
  el('failed').replaceChildren(...data.failed.map(r=>node('li',r.kind+' ('+r.total+'): '+r.result)));
}
el('refresh').onclick=()=>action(el('refresh'),async()=>{});
el('onboard').onsubmit=(e)=>{
  e.preventDefault();void action(e.submitter,async()=>{await api('/admin/onboard',{phone:el('number').value});return 'Dealer number is active.';});
};
el('stock').onsubmit=(e)=>{
  e.preventDefault();void action(e.submitter,async()=>{
    const file=el('file').files[0];if(!file||file.size>2000000)throw new Error('Select a stock CSV up to 2 MB');
    const r=await api('/admin/stock',{csv:await file.text()});el('file').value='';return 'Stock uploaded: '+r.parts+' parts.';
  });
};
load().catch(()=>{el('notice').textContent='Could not load the dealer console.';el('notice').className='error';});
