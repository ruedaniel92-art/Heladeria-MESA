const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'../assets/js/modules/reader.js'));

async function fixture() {
  const { createReader } = await import('data:text/javascript;base64,' + source.toString('base64'));
  const reads = [];
  let target = 'sale', timeStamp = 0;
  const reader = createReader(() => target, (tab, code) => reads.push([tab, code]));
  function send(key, delay = 10, options = {}, editing = false) {
    let prevented = false;
    timeStamp += delay;
    reader.keydown({ key, timeStamp, preventDefault() { prevented = true; }, ...options }, editing);
    return prevented;
  }
  function type(value, delay, editing) {
    for (const key of value) send(key, delay, {}, editing);
  }
  return { reads, send, type, reset:reader.reset, tab(value) { target = value; } };
}

module.exports = [
  { name:'lector permanente conserva ceros y distingue lecturas sucesivas y pestañas', async run() {
    const f = await fixture();
    for (const tab of ['sale','sale','purchase-history','bucket']) {
      f.tab(tab);
      f.type('0012345');
      assert.equal(f.send('Enter'),true);
    }
    assert.deepEqual(f.reads,['sale','sale','purchase-history','bucket'].map(tab=>[tab,'0012345']));
    f.send('Shift');
    f.type('m-0.8');
    f.send('Enter');
    assert.deepEqual(f.reads.at(-1),['bucket','M-0.8']);
  }},
  { name:'lector omite escritura normal, atajos, composición, repetición y lecturas incompletas', async run() {
    const f = await fixture();
    f.type('0012345',100);
    assert.equal(f.send('Enter'),false);
    f.type('123');
    assert.equal(f.send('Enter'),false);
    for (const flag of ['ctrlKey','metaKey','altKey','repeat','isComposing','defaultPrevented']) {
      f.type('12345');
      f.send('6',10,{[flag]:true});
      f.send('Enter');
    }
    f.type('12#3456');
    f.send('Enter');
    f.type('0'.repeat(65));
    f.send('Enter');
    f.type('12345');
    f.send('Enter',100);
    assert.deepEqual(f.reads,[]);
  }},
  { name:'lector cancela cambios de pestaña y protege botones y formularios durante una pausa', async run() {
    const f = await fixture();
    f.type('000012');
    f.tab('bucket');
    assert.equal(f.send('Enter'),true);
    f.type('000012');
    f.reset();
    f.send('Enter');
    f.tab(null);
    f.type('000012');
    assert.equal(f.send('Enter'),true);
    f.tab('sale');
    f.type('000012',10,true);
    assert.equal(f.send('Enter',10,{},true),true);
    assert.equal(f.send('Enter'),false);
    assert.deepEqual(f.reads,[]);
  }}
];
