import https from'node:https';import{execFileSync}from'node:child_process';import{mkdtemp,readFile,rm}from'node:fs/promises';import{tmpdir}from'node:os';import{join}from'node:path';
export async function connectorTlsFixture(create){
 const dir=await mkdtemp(join(tmpdir(),'connector-tls-'));
 try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(dir,'key'),'-out',join(dir,'cert'),'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1'],{stdio:'pipe'});
  const key=await readFile(join(dir,'key')),cert=await readFile(join(dir,'cert'));let app;
  const server=https.createServer({key,cert},(req,res)=>app.emit('request',req,res));await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='https://127.0.0.1:'+server.address().port;app=create(base);
  return{base,app,async request(path,{method='GET',body,headers={}}={}){return new Promise((resolve,reject)=>{const req=https.request(base+path,{method,rejectUnauthorized:false,headers:{'content-type':'application/json',...headers}},res=>{let text='';res.setEncoding('utf8');res.on('data',x=>text+=x);res.on('end',()=>resolve({status:res.statusCode,body:res.headers['content-type']?.startsWith('application/json')?JSON.parse(text):text,headers:res.headers}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});},async stop(){server.closeAllConnections();await new Promise(r=>server.close(r));}};
 }finally{await rm(dir,{recursive:true,force:true});}
}
