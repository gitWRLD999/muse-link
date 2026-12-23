import {spawn, execFile} from 'node:child_process';
import path from 'node:path';
import {existsSync} from 'node:fs';

export function museExecutable(env=process.env) {
  if (env.MUSE_LINK_CLI) {
    if(!path.isAbsolute(env.MUSE_LINK_CLI)) throw Error('MUSE_LINK_CLI must be an absolute path');
    return env.MUSE_LINK_CLI;
  }
  if (process.platform==='win32') {
    const exe=path.join(env.LOCALAPPDATA || '', 'CodexMuse','venv','Scripts','muse-cli.exe');
    if (path.isAbsolute(exe) && existsSync(exe)) return exe;
  }
  return 'muse-cli';
}

const options=()=>({windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',MUSE_NO_UPDATE_CHECK:'1'}});
export async function museCli(args) {
  // Local terminal only. Never map the passthrough to remote RPC.
  return new Promise((resolve,reject)=>{
    const proc=spawn(museExecutable(),args,{...options(),stdio:'inherit'});
    proc.once('error',()=>reject(Error('Install muse-cli or set MUSE_LINK_CLI to its executable.')));
    proc.once('exit',code=>resolve(code??1));
  });
}
const thread={type:'string',minLength:1,maxLength:256};
const limit={type:'integer',minimum:1,maximum:100};
const defs=[
  ['status','Check the current Muse connection.'],
  ['threads','List Muse chats.'],
  ['history','Read recent messages.',{thread,limit}],
  ['goals','List Muse goals.'],
  ['tasks','List scheduled tasks.'],
  ['task-runs','List recent task runs.',{limit}],
  ['send','Send a single authorized message. Check history before retrying.',{text:{type:'string',minLength:1,maxLength:8000},thread,wait:{type:'integer',minimum:0,maximum:120}}]
];
export function museTools(send=false) {
  return defs.filter(([key])=>send || key!=='send').map(([key,description,properties={}])=>({
    name:'muse_'+key.replace('-','_'),description,
    inputSchema:{type:'object',properties,additionalProperties:false,required:key==='send'?['text']:[]},
    annotations:{readOnlyHint:key!=='send',openWorldHint:true}
  }));
}
export function museArgs(name,args={},send=false) {
  const schema=museTools(send).find(t=>t.name===name)?.inputSchema;
  if(!schema || !args || typeof args!=='object' || Array.isArray(args) ||
     schema.required.some(k=>!Object.hasOwn(args,k))) throw Error('Unknown or disabled Muse operation or missing argument');
  const argv=[name.slice(5).replace('_','-')];
  for (const [k,v] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties,k)) throw Error('Unexpected Muse parameter');
    const p=schema.properties[k];
    if (p.type==='integer' ? !Number.isSafeInteger(v)||v<p.minimum||v>p.maximum :
        typeof v!=='string'||!v.trim()||v.includes('\0')||v.length>p.maxLength) throw Error('Invalid Muse parameter');
    if(k!=='text') argv.push('--'+k+'='+v);
  }
  if(name==='muse_send') argv.push('--',args.text);
  return argv;
}
export function callMuse(argv) {
  return new Promise((resolve,reject)=>{
    const p=execFile(museExecutable(),argv,{...options(),maxBuffer:4*1024*1024,timeout:135000},(err,out)=>{
      if(err) return reject(Error('Muse CLI unavailable or timed out. Check local status and history before retrying.'));
      try {resolve(JSON.parse(out));} catch {reject(Error('Expected JSON from Muse CLI. Check history before retrying.'));}
    });
    p.stdin?.end();
  });
}
export async function startMuseMcp(allowSend) {
  const {Server}=await import('@modelcontextprotocol/sdk/server/index.js');
  const {StdioServerTransport}=await import('@modelcontextprotocol/sdk/server/stdio.js');
  const {CallToolRequestSchema,ListToolsRequestSchema}=await import('@modelcontextprotocol/sdk/types.js');
  const server=new Server({name:'muse-link-local',version:'1.5.0'},{capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:museTools(allowSend)}));
  server.setRequestHandler(CallToolRequestSchema,async({params})=>{
    try {
      const output=await callMuse(museArgs(params.name,params.arguments,allowSend));
      return {content:[{type:'text',text:JSON.stringify(output)}]};
    } catch(e) {return {isError:true,content:[{type:'text',text:e.message}]};}
  });
  await server.connect(new StdioServerTransport());
  return server;
}
