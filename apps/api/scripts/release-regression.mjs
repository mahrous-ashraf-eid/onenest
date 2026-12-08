// Serial, resumable verification. All subprocesses settle before this runner exits.
import{createHash}from'node:crypto';import{spawn,spawnSync}from'node:child_process';import{readdir,readFile,writeFile,rename}from'node:fs/promises';import{fileURLToPath}from'node:url';
let ownedChild=null,interrupted=false;
const killOwned=signal=>{if(ownedChild)try{process.kill(-ownedChild.pid,signal);}catch{}};
for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>{if(interrupted)return;interrupted=true;killOwned('SIGTERM');setTimeout(()=>{killOwned('SIGKILL');process.exit(1);},5000);});
process.on('exit',()=>killOwned('SIGKILL'));
const apiRoot=fileURLToPath(new URL('../',import.meta.url));
const core=(await readdir(new URL('../test/',import.meta.url))).filter(n=>n.endsWith('.test.mjs')).sort().map(n=>'test/'+n);
const proofs=['scripts/test-entrypoint188.mjs','scripts/test-migrations190.mjs'];
const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
const allowed=new Set(['--list','--proofs-only','--state','--budget-ms']);for(let i=0;i<args.length;i++){if(!allowed.has(args[i]))throw Error('unknown option');if(['--state','--budget-ms'].includes(args[i]))i++;}
const files=args.includes('--proofs-only')?proofs:[...core,...proofs];
if(args.includes('--list'))console.log(JSON.stringify({mode:'serial',coreFiles:args.includes('--proofs-only')?0:core.length,proofFiles:proofs.length,files},null,2));
else{
 const revision=spawnSync('git',['rev-parse','HEAD'],{cwd:apiRoot,encoding:'utf8'}).stdout.trim();if(spawnSync('git',['status','--porcelain','--untracked-files=all'],{cwd:apiRoot,encoding:'utf8'}).stdout.trim())throw Error('source tree dirty including untracked files');const configuration=createHash('sha256').update(JSON.stringify({node:process.version,exec:process.execPath,environment:Object.fromEntries(Object.entries({...process.env,AI_PROVIDER:'mock'}).filter(([k])=>/^(AI_|ALLOW_FAILING_MOCK$|KEEP_HELP_FRAMES$|PROOF_DIR$|APP_|PG|DATABASE_URL$|NODE_|ONENEST_|CHANNEL_|PLATFORM_ADMINS$|PORT$|RATE_LIMIT_MAX$|SHOPPER_|TRUST_PROXY$|PATH$|HOME$|TMPDIR$|LANG$|LC_|TZ$|CHROME|PUPPETEER)/.test(k)).sort(([a],[b])=>a.localeCompare(b)))})).digest('hex');const statePath=option('--state'),budget=Math.min(Number(option('--budget-ms')||15000),15000);if(!(budget>0))throw Error('invalid budget');let state={revision,configuration,files,passed:[],failed:null,inProgress:null};
 if(statePath){try{state=JSON.parse(await readFile(statePath,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}if(state.configuration!==configuration||state.revision!==revision||JSON.stringify(state.files)!==JSON.stringify(files))throw Error('state revision or file inventory mismatch');if(state.inProgress)throw Error('interrupted child unresolved: investigate with new state after recovery');if(state.failed)throw Error('previous failure requires investigation and new state, not automatic retry');if(state.passed.some((f,i)=>f!==files[i]))throw Error('invalid pass prefix');}
 const save=async()=>{if(statePath){await writeFile(statePath+'.tmp',JSON.stringify(state,null,2));await rename(statePath+'.tmp',statePath);}};await save();const start=Date.now();
 for(const file of files.slice(state.passed.length)){
 if(interrupted||Date.now()-start>=budget)break;
 state.inProgress=file;await save();console.log('BEGIN '+file);const result=await new Promise(resolve=>{const child=spawn(process.execPath,['--test',file],{cwd:apiRoot,env:{...process.env,AI_PROVIDER:'mock'},stdio:'inherit',detached:true});ownedChild=child;let timedOut=false,killTimer;const timer=setTimeout(()=>{timedOut=true;try{process.kill(-child.pid,'SIGTERM');}catch{}killTimer=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL');}catch{}},5000);},90000);child.once('error',error=>{clearTimeout(timer);resolve({error});});child.once('close',(status,signal)=>{clearTimeout(timer);clearTimeout(killTimer);try{process.kill(-child.pid,'SIGKILL');}catch{}ownedChild=null;resolve({status,signal,error:interrupted?{code:'INTERRUPTED'}:timedOut?{code:'TIMEOUT'}:null});});});
 if(result.error||result.signal||result.status!==0){state.inProgress=null;state.failed={file,status:result.status,signal:result.signal,error:result.error?.code||null};await save();console.error('STOP failed or timed out '+file+'; passed files='+state.passed.length+'/'+files.length);process.exitCode=1;break;}
 state.inProgress=null;state.passed.push(file);await save();console.log('DONE '+file);
 }
 if(!state.failed&&state.passed.length<files.length)process.exitCode=75;
 console.log('Release regression passed files='+state.passed.length+'/'+files.length+'; '+(state.passed.length===files.length?'RUN COMPLETE':'INCOMPLETE')+'; not production certification');
}
