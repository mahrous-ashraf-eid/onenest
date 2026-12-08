// Read a provider response with a byte cap. Never fall back to unbounded json().
export async function readBoundedProviderJson(response, limit=65536) {
 const reader=response.body?.getReader();if(!reader)throw new Error('provider-body-unavailable');
 const chunks=[];let size=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw new Error('provider-body-too-large');chunks.push(value);}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));
 }catch(e){try{await reader.cancel();}catch{}throw e;}
 finally{reader.releaseLock();}
}
