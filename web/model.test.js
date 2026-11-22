// Запуск: node model.test.js  (тесты модели без браузера)
const M = require('./model.js');
const res = M.selfTest();
res.forEach((r) => console.log(r.pass ? '✓' : '✗', r.name));
const bad = res.filter((r) => !r.pass).length;
console.log(`${res.length - bad}/${res.length}`);
process.exit(bad ? 1 : 0);
