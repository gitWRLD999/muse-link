import test from 'node:test';
import assert from 'node:assert/strict';
import {museArgs,museTools,museExecutable} from '../src/muse.mjs';
import {validateWsl,wslDispatch} from '../src/wsl.mjs';
import {createEngines,engineForTool} from '../src/engines.mjs';

const spec={kind:'wsl',distro:'Example',user:'owner',root:'/home/owner/project'};
test('read-only workspace lists without starting WSL and rejects changes',async()=>{
  const result=await wslDispatch(spec,{method:'list'});
  assert.equal(result.tools.length,5);
  assert.ok(result.tools.every(t=>t.annotations.readOnlyHint));
  await assert.rejects(wslDispatch(spec,{method:'call',tool:'wsl_write'}),/disabled/);
  for(const patch of [{user:'root'},{distro:'--other'},{root:'/'},{root:'/a/../b'},{writable:'true'}])
    assert.throws(()=>validateWsl({...spec,...patch}));
});
test('workspace arguments cannot override host settings',async()=>{
  const req={method:'call',tool:'wsl_read',arguments:{path:'example'}};
  await assert.rejects(wslDispatch(spec,{...req,arguments:{...req.arguments,root:'/tmp'}}),/Invalid/);
  const result=await wslDispatch(spec,req,async(_,q)=>({text:q.args.path,root:q.root}));
  assert.equal(JSON.parse(result.content[0].text).root,spec.root);
  const err=await wslDispatch(spec,req,async()=>({error:'missing'}));
  assert.ok(err.isError);
});
test('agent includes workspace only when configured',async()=>{
  const config={engines:{regular_chrome:{kind:'chrome'},sidescreen:{kind:'sidescreen'},agent:{kind:'agent',workspace:'linux'},linux:spec}};
  const svc=createEngines(config);
  assert.equal(engineForTool(config,{engine:'agent',tool:'wsl_list'}),'linux');
  assert.ok((await svc.dispatch({engine:'agent',method:'list'})).tools.some(t=>t.name==='wsl_tail'));
  delete config.engines.agent.workspace;
  assert.ok(!(await svc.dispatch({engine:'agent',method:'list'})).tools.some(t=>t.name==='wsl_tail'));
  await svc.close();
});
test('Muse account tools default to reads and pass text as one literal argument',()=>{
  assert.ok(museTools().every(t=>t.annotations.readOnlyHint));
  assert.throws(()=>museArgs('muse_send',{text:'x'}));
  assert.deepEqual(museArgs('muse_send',{text:'--hello 🌻',wait:0},true),['send','--wait=0','--','--hello 🌻']);
  assert.throws(()=>museArgs('muse_history',{download:'/tmp'}));
  assert.throws(()=>museArgs('muse_history',{limit:101}));
  assert.throws(()=>museArgs('muse_raw',{},true));
  assert.throws(()=>museExecutable({MUSE_LINK_CLI:'relative'}));
  assert.deepEqual(museArgs('muse_task_runs',{limit:1}),['task-runs','--limit=1']);
});

test('older SideScreen transport lists the four compatible actions only',async()=>{
  const svc=createEngines({engines:{side:{kind:'sidescreen',transport:'oneshot'}}});
  try {
    const result=await svc.dispatch({method:'list',engine:'side'});
    assert.deepEqual(result.tools.map(t=>t.name).sort(),['sidescreen_act','sidescreen_observe','sidescreen_status','sidescreen_windows']);
    await assert.rejects(svc.dispatch({method:'call',engine:'side',tool:'sidescreen_steps'}),/Unknown SideScreen/);
  } finally {await svc.close();}
});
