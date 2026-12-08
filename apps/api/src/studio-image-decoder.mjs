import sharp from'sharp';import{createHash}from'node:crypto';
let busy=false;
function validChunks(input){let pos=8,first=true,ended=false;while(pos+12<=input.length){const n=input.readUInt32BE(pos),end=pos+12+n;if(end>input.length)return false;const type=input.toString('ascii',pos+4,pos+8);if(first&&type!=='IHDR'||type==='acTL'||type==='fcTL'||type==='fdAT')return false;first=false;let crc=0xffffffff;for(const b of input.subarray(pos+4,pos+8+n)){crc^=b;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}if(((crc^0xffffffff)>>>0)!==input.readUInt32BE(pos+8+n))return false;pos=end;if(type==='IEND'){ended=n===0;break;}}return ended&&pos===input.length;}

export async function normalizeStudioPng(base64){
 if(typeof base64!=='string'||base64.length>699052||!base64.length||base64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))return{error:400,message:'صورة PNG صالحة حتى512كيلوبايت مطلوبة'};
 if(busy)return{error:429,message:'معالجة صورة أخرى جارية، حاول بعد قليل'};
 const input=Buffer.from(base64,'base64');if(input.length>524288||input.toString('base64')!==base64||!input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return{error:400,message:'ملف PNG صالح فقط مطلوب'};
 if(!validChunks(input))return{error:400,message:'ملف PNG ناقص أو غير صالح'};
 busy=true;try{const options={failOn:'warning',limitInputPixels:4194304,limitInputChannels:4,unlimited:false},meta=await sharp(input,options).metadata();if(meta.format!=='png'||(meta.pages||1)!==1||!meta.width||!meta.height||meta.width>4096||meta.height>4096)throw Error();const{data,info}=await sharp(input,options).resize({width:1024,height:1024,fit:'inside',withoutEnlargement:true}).png().toBuffer({resolveWithObject:true});if(data.length>1048576)throw Error();return{data,width:info.width,height:info.height,sha256:createHash('sha256').update(data).digest('hex')};}catch{return{error:400,message:'تعذّر قراءة الصورة. PNG ثابت حتى4مليون بكسل فقط'};}finally{busy=false;}
}
