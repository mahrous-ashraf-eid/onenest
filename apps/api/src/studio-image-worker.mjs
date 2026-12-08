// Dedicated one-request decoder process. No DB/app configuration or inherited secret environment.
import{normalizeStudioPng}from'./studio-image-decoder.mjs';
const chunks=[];let size=0;for await(const x of process.stdin){size+=x.length;if(size>699052)process.exit(2);chunks.push(x);}const result=await normalizeStudioPng(Buffer.concat(chunks).toString('ascii'));if(result.error){process.stdout.write(JSON.stringify({error:400}));}else{process.stdout.write(JSON.stringify({...result,data:result.data.toString('base64')}));}
