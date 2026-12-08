# Synthetic actual-nginx proof. No live app, provider, credentials or deployment.
import argparse, http.server, os, pathlib, signal, socket, ssl, subprocess, tempfile, threading, time, urllib.request, urllib.error
parser=argparse.ArgumentParser()
parser.add_argument('--template',default=str(pathlib.Path(__file__).with_name('nginx.conf.example')))
parser.add_argument('--expect-exposed',action='store_true')
args=parser.parse_args()
def port():
 with socket.socket() as s:
  s.bind(('127.0.0.1',0));return s.getsockname()[1]
http_port,https,upstream=port(),port(),port()
marker='SYNTHETIC_META_VERIFY_440'
class Fixture(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  code=int(self.headers.get('X-Fixture-Status','200'))
  self.send_response(code);self.end_headers();self.wfile.write(b'fixture')
 def log_message(self,*args):pass
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args):return None
with tempfile.TemporaryDirectory(prefix='meta-log-440-') as d:
 p=pathlib.Path(d)
 subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',d+'/key.pem','-out',d+'/cert.pem','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],check=True,capture_output=True)
 s=pathlib.Path(args.template).read_text().replace('CHANGE_ME_DOMAIN','localhost').replace('listen 80;',f'listen 127.0.0.1:{http_port};').replace('listen [::]:80;','').replace('listen 443 ssl;',f'listen 127.0.0.1:{https} ssl;').replace('listen [::]:443 ssl;','').replace('/etc/onenest/tls/fullchain.pem',d+'/cert.pem').replace('/etc/onenest/tls/privkey.pem',d+'/key.pem').replace('/var/log/nginx/onenest-error.log',d+'/error.log').replace('127.0.0.1:8787','127.0.0.1:'+str(upstream))
 (p/'nginx.conf').write_text('pid '+d+'/nginx.pid;\nerror_log '+d+'/global-error.log;\nevents{}\nhttp{access_log '+d+'/fallback-access.log;client_body_temp_path '+d+'/body;proxy_temp_path '+d+'/proxy;fastcgi_temp_path '+d+'/fastcgi;uwsgi_temp_path '+d+'/uwsgi;scgi_temp_path '+d+'/scgi;\n'+s+'\n}\n')
 binary=os.environ.get('NGINX_BIN','nginx')
 subprocess.run([binary,'-t','-p',d,'-c',d+'/nginx.conf'],check=True,capture_output=True)
 proc=subprocess.Popen([binary,'-p',d,'-c',d+'/nginx.conf','-g','daemon off;'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
 context=ssl.create_default_context(cafile=d+'/cert.pem')
 opener=urllib.request.build_opener(NoRedirect,urllib.request.HTTPSHandler(context=context))
 def request(path,tls=True,headers=None,data=None):
  url=(f'https://localhost:{https}' if tls else f'http://127.0.0.1:{http_port}')+path
  try:
   with opener.open(urllib.request.Request(url,headers=headers or {},data=data),timeout=3) as r:return r.status,r.headers,r.read()
  except urllib.error.HTTPError as e:return e.code,e.headers,e.read()
 paths=['/webhooks/meta/chn_fixture','/webhooks/meta','/webhooks/meta/chn_fixture/','/webhooks/meta/chn_fixture/extra','/webhooks/%6deta/chn_fixture','/webhooks/meta%2Fchn_fixture','/webhooks//meta/chn_fixture','/webhooks/meta/./chn_fixture']
 service=None
 try:
  for _ in range(80):
   try:
    assert request('/health/live')[0]==502;break
   except urllib.error.URLError:time.sleep(.05)
  else:raise AssertionError('proxy not ready')
  for path in paths:
   assert request(path+'?hub.verify_token='+marker)[0]==502
   status,headers,_=request(path+'?hub.verify_token='+marker,False)
   assert status==(308 if args.expect_exposed else 400),(path,status)
   assert (headers.get('Location') is not None)==args.expect_exposed
  # Neighbour paths retain ordinary diagnostics and HTTP redirect policy.
  for path in ['/webhooks/metadata/fixture','/webhooks/metax','/webhooks/meta-other/fixture','/health/live']:
   assert request(path)[0]==502
   assert request(path,False)[0]==308
  if not args.expect_exposed:
   # Existing callbacks remain protected and ordinary API behavior unchanged.
   for flow in ['facebook-business','instagram-login']:
    path='/connect/callback/'+flow+'?code='+marker
    assert request(path)[0]==502
    status,headers,_=request(path,False);assert status==400 and not headers.get('Location')
   # nginx-generated body-limit error must also stay in the scoped location.
   assert request('/webhooks/meta/fixture?hub.verify_token='+marker,data=b'x'*102401)[0]==413
   service=http.server.HTTPServer(('127.0.0.1',upstream),Fixture)
   thread=threading.Thread(target=service.serve_forever,daemon=True);thread.start()
   for code in [200,400,401,403,405,429,500]:
    status,_,body=request('/webhooks/meta/fixture?hub.verify_token='+marker,headers={'X-Fixture-Status':str(code)})
    assert status==code and body==b'fixture',(code,status)
 finally:
  if service:service.shutdown();service.server_close();thread.join(3)
  proc.send_signal(signal.SIGTERM);out,err=proc.communicate(timeout=5)
 logs=b'\n'.join(x.read_bytes() for x in p.glob('*.log'))+out+err
 assert b'/health/live' in logs and b'/webhooks/metadata/fixture' in logs,'ordinary upstream diagnostics lost'
 exposed=marker.encode() in logs
 assert exposed==args.expect_exposed,'unexpected marker visibility in proxy logs'
 print(('REPRODUCED baseline exposure' if exposed else 'PASS scoped suppression')+': 8 Meta normalized/subtree paths; HTTP '+('308 reflects query' if exposed else '400 no redirect')+'; ordinary neighbour diagnostics retained.')
 if not exposed:print('PASS callback regression; scoped nginx413; upstream200/400/401/403/405/429/500 preserved. No global parse/TLS/crash/CDN/APM guarantee.')
