'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {phone,stockCsv,orderLines,split,csv,fresh,day}=require('../src/dealerMode/domain');
const {authentic}=require('../src/dealerMode/server');

test('stock preserves leading zeros and rejects duplicate parts or extra columns',()=>{
  assert.equal(stockCsv('part_no,available_qty\n00123,6\nA2,0')['00123'],6);
  assert.throws(()=>stockCsv('part_no,available_qty\nA,2\na,3'),/Duplicate/);
  assert.throws(()=>stockCsv('part_no,available_qty,price\nA,2,3'),/columns/);
});
test('approval uses remaining stock, not the original snapshot balance',()=>{
  const lines=orderLines('00123,4\n00123,6\nA2 2');
  assert.deepEqual(split(lines,{'00123':6,A2:2},{'00123':2}),[
    {part_no:'00123',requested_qty:10,dealer_qty:4},{part_no:'A2',requested_qty:2,dealer_qty:2}
  ]);
  assert.throws(()=>split(lines,{'00123':6},{'00123':2},{'00123':5}),/exceeds/);
});
test('freshness is strict and addressed to an international number',()=>{
  const now=Date.now();
  assert.equal(fresh(now-day+1,now),true);
  assert.equal(fresh(now-day,now),false);
  assert.equal(fresh(null,now),false);
  assert.equal(phone('+919876543210'),'919876543210');
});
test('CSV includes all lines and prevents spreadsheet formula injection',()=>{
  assert.match(csv({customer_name:'=1+1',lines:[{part_no:'00123',requested_qty:10},{part_no:'A2',requested_qty:2}]}),
    /"00123",10,"'=1\+1"\r\n"A2",2/);
});
test('Meta signatures require raw body and a configured secret',()=>{
  const raw=Buffer.from('{}'), secret='test-secret';
  const sig='sha256='+createHmac('sha256',secret).update(raw).digest('hex');
  assert.equal(authentic(raw,sig,secret),true);
  assert.equal(authentic(raw,sig,''),false);
  assert.equal(authentic(Buffer.from('{ }'),sig,secret),false);
});
