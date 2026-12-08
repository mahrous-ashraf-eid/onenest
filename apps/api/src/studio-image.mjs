import { fileURLToPath as __fu } from 'node:url';
import{spawn}from'node:child_process';import{createHash}from'node:crypto';
let busy=false;
// Private process budget helper. Alternate worker is used only by local fault fixtures, never HTTP config.
export function runImageWorker(base64,{worker=new URL('./studio-image-worker.mjs',import.meta.url),deadlineMs=5000,outputLimit=1500000}={}){
 return new Promise(resolve=>{let child,done=false,chunks=[],size=0;const finish=out=>{if(done)return;done=true;clearTimeout(timer);resolve(out);};let timer;
  try{child=spawn(process.execPath,['--max-old-space-size=96',__fu(worker)],{env:{...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}:{PATH:'/usr/bin:/bin'}),LANG:'C.UTF-8',VIPS_CONCURRENCY:'1',MALLOC_ARENA_MAX:'2'},stdio:['pipe','pipe','ignore']});}catch{return finish({error:400,message:'تعذّرت معالجة الصورة'});}
  timer=setTimeout(()=>child.kill('SIGKILL'),deadlineMs);child.stdout.on('data',x=>{size+=x.length;if(size>outputLimit){chunks=[];child.kill('SIGKILL');}else chunks.push(x);});child.on('error',()=>finish({error:400,message:'تعذّرت معالجة الصورة'}));child.stdin.on('error',()=>{});child.on('close',code=>{if(code!==0||size>outputLimit)return finish({error:400,message:'تعذّرت معالجة الصورة ضمن الحدود'});try{const x=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(x.error||typeof x.data!=='string'||x.data.length>1398104)throw Error();const data=Buffer.from(x.data,'base64');if(!data.length||data.length>1048576||data.toString('base64')!==x.data||!Number.isSafeInteger(x.width)||!Number.isSafeInteger(x.height)||x.width<1||x.height<1||x.width>1024||x.height>1024||createHash('sha256').update(data).digest('hex')!==x.sha256)throw Error();finish({data,width:x.width,height:x.height,sha256:x.sha256});}catch{finish({error:400,message:'تعذّرت قراءة الصورة'});}});child.stdin.end(base64);
 });
}
export async function normalizeStudioPng(base64){
 if(typeof base64!=='string'||!base64.length||base64.length>699052||base64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))return{error:400,message:'صورة PNG صالحة حتى512كيلوبايت مطلوبة'};
 if(busy)return{error:429,message:'معالجة صورة أخرى جارية، حاول بعد قليل'};busy=true;try{return await runImageWorker(base64);}finally{busy=false;}
}
