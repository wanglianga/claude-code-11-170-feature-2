// 柜台入口：本地角色模拟（sessionStorage.user='clerk'）通过后动态加载柜台核心；
// 交接/保管指引数据（handover.js / inventory.js）只在对应操作时按需动态导入。
// 游客会话不加载任何柜台资产。
const app = document.querySelector('#app');
const user = sessionStorage.getItem('user') || 'public';

if (user !== 'clerk') {
  app.textContent = '此页面需要柜台身份';
} else {
  const core = await import('/staff-core.js');
  drawDesk(app, core);
}

function drawDesk(app, core) {
  const ID = 'LF-014';
  app.innerHTML = '<h1>柜台交接</h1><p><a href="/tracking.html">寄递查看（失主侧寄递交还页）</a></p><output></output>'
    + '<button id=verify>核实际原站</button><button id=go>移交到 West</button>'
    + '<button id=recv>确认接收</button><button id=hist>打开保管历史</button><article></article>';
  const out = app.querySelector('output');
  const pane = app.querySelector('article');
  const refresh = () => core.output(out, ID + ' · ' + core.custody(ID).actualStation);
  refresh();

  app.querySelector('#verify').onclick = () => {
    const view = core.custody(ID);
    pane.textContent = ID + ' 实际归属：' + view.actualStation;
    for (const p of view.pending) {
      const note = document.createElement('p');
      note.textContent = `拟移交 ${p.from} → ${p.to}（未确认接收，不计入实际归属）`;
      pane.append(note);
    }
  };

  app.querySelector('#go').onclick = async () => {
    const start = performance.now();
    const { instructions } = await import('/handover.js');   // 延迟资产，点击才请求
    const row = instructions[12];
    const from = core.custody(ID).actualStation;
    core.planTransfer('West', ID);                            // 只登记拟移交，归属不变
    pane.textContent = row.code + ' ' + row.text;
    const note = document.createElement('p');
    note.textContent = `已登记拟移交：${from} → West（待接收，实际归属仍为 ${core.custody(ID).actualStation}）`;
    pane.append(note);
    refresh();
    window.lastActionMs = performance.now() - start;
  };

  app.querySelector('#recv').onclick = () => {
    const done = core.confirmReceipt(ID);                     // 确认接收后归属才变更
    pane.textContent = done ? `已确认接收：${ID} 现归属 ${done.actualStation}` : '没有待接收的移交';
    refresh();
  };

  app.querySelector('#hist').onclick = async () => {
    const start = performance.now();
    const { instructions } = await import('/inventory.js');   // 延迟资产，点击才请求
    const row = instructions[12];
    pane.textContent = row.code + ' ' + row.text;
    for (const e of core.history(ID)) {
      const line = document.createElement('p');
      line.dataset.event = e.id;
      line.textContent = [e.id, e.from, e.to, e.status].join(' · ');
      pane.append(line);
    }
    window.lastActionMs = performance.now() - start;
  };
}
