import {readFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import path from 'node:path';

const helper = readFileSync(new URL('../scripts/wsl-files.py', import.meta.url), 'utf8');
const file = {type:'string', description:'Path relative to the configured Linux root. No links or parent traversal.'};
const offset = {type:'integer', minimum:0};
const limit = {type:'integer', minimum:1, maximum:262144};
function tool(name, description, properties, required=['path']) {
  return {name, description, inputSchema:{type:'object', properties, required, additionalProperties:false},
    annotations:{readOnlyHint:name!=='wsl_write', destructiveHint:name==='wsl_write', openWorldHint:false}};
}
export function validateWsl(s) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,79}$/.test(s.distro || '') ||
      !/^[a-z_][a-z0-9_-]{0,63}$/.test(s.user || '') || s.user==='root')
    throw Error('Set a WSL distribution and non-root Linux user');
  if (typeof s.root!=='string' || !s.root.startsWith('/') || s.root==='/' ||
      path.posix.resolve(s.root)!==s.root || /[\x00-\x1f\\]/.test(s.root))
    throw Error('Set an absolute Linux workspace directory');
  if (s.writable !== undefined && typeof s.writable !== 'boolean') throw Error('writable must be boolean');
}
export function wslTools(s) {
  const tools=[
    tool('wsl_list','List one WSL directory. Offset and limit count entries.',{path:file,offset,limit:{...limit,maximum:500}},[]),
    tool('wsl_search','Find literal text in source files. Scoped, capped at 16 MiB. Skips caches, nested artifacts, archives, scratch and data.',{path:file,query:{type:'string',minLength:1,maxLength:200},limit:{...limit,maximum:100}},['query']),
    tool('wsl_read','Read UTF-8 text. Offsets and limits count bytes. Use next for continuation. Full reads include sha256.',{path:file,offset,limit}),
    tool('wsl_tail','Read the last bytes of a text file without scanning its history.',{path:file,limit}),
    tool('wsl_image','View one PNG or JPEG up to 5 MiB on request.',{path:file})];
  if(s.writable) tools.push(tool('wsl_write','Write authorized text only. Specify new to create, or the current complete read digest to replace. Read again on conflict.',
    {path:file,text:{type:'string',maxLength:262144},expected:{type:'string',pattern:'^(new|[0-9a-f]{64})$'}},['path','text','expected']));
  return tools;
}

export function runLinux(s, input) {
  if (process.platform!=='win32') throw Error('The WSL host must run on Windows');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows','System32','wsl.exe');
  const args=['--distribution',s.distro,'--user',s.user,'--cd','/','--exec','/usr/bin/python3','-I','-c',helper];
  return new Promise((resolve,reject)=>{
    const child=execFile(exe,args,{windowsHide:true,timeout:25000,maxBuffer:8*1024*1024},(err,out)=>{
      if(err) return reject(Error('WSL operation failed. Check distro, user and Python. Recheck before retrying writes.'));
      try {resolve(JSON.parse(out));} catch {reject(Error('Invalid WSL reply. Check the selected distro and Python.'));}
    });
    child.stdin.on('error',()=>{}); // Failed launch/early exits are reported by execFile.
    child.stdin.end(JSON.stringify(input));
  });
}

export async function wslDispatch(spec, request, run=runLinux) {
  validateWsl(spec);
  const tools=wslTools(spec);
  if(request.method==='list') return {tools};
  const args=request.arguments??{}, t=tools.find(x=>x.name===request.tool);
  if(request.method!=='call'||!t) throw Error('Unknown or disabled WSL tool');
  const {properties,required}=t.inputSchema;
  if(!args || typeof args!=='object'||Array.isArray(args) || required.some(k=>!Object.hasOwn(args,k)) ||
     Object.keys(args).some(k=>!Object.hasOwn(properties,k) || (properties[k].type==='string' ?
       typeof args[k]!=='string' : !Number.isSafeInteger(args[k])))) throw Error('Invalid workspace arguments');
  const result=await run(spec,{root:spec.root,writable:spec.writable===true,tool:t.name,args});
  if(result.type==='image')return {content:[result]};
  return {isError:!!result.error,content:[{type:'text',text:JSON.stringify(result)}]};
}
