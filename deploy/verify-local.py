import tempfile,pathlib,subprocess,socket,threading,http.server,json,ssl,urllib.request,time,os,signal,hashlib
root=pathlib.Path(__file__).resolve().parent.parent;binary=os.environ.get('NGINX_BIN','nginx')
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  body=json.dumps({'forwarded':self.headers.get('X-Forwarded-For'),'host':self.headers.get('Host'),'proto':self.headers.get('X-Forwarded-Proto')}).encode();self.send_response(200);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
 def log_message(self,*args):pass
server=http.server.HTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
http,https=port(),port()
with tempfile.TemporaryDirectory(prefix='onenest-deploy194-') as d:
 p=pathlib.Path(d);subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',d+'/key.pem','-out',d+'/cert.pem','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 s=(root/'deploy/nginx.conf.example').read_text().replace('CHANGE_ME_DOMAIN','localhost').replace('listen 80;',f'listen 127.0.0.1:{http};').replace('listen [::]:80;','').replace('listen 443 ssl;',f'listen 127.0.0.1:{https} ssl;').replace('listen [::]:443 ssl;','').replace('/etc/onenest/tls/fullchain.pem',d+'/cert.pem').replace('/etc/onenest/tls/privkey.pem',d+'/key.pem').replace('/var/log/nginx/onenest-error.log',d+'/error.log').replace('127.0.0.1:8787','127.0.0.1:'+str(server.server_port))
 (p/'nginx.conf').write_text('pid '+d+'/nginx.pid;\nerror_log '+d+'/global-error.log;\nevents{}\nhttp{access_log off;client_body_temp_path '+d+'/body;proxy_temp_path '+d+'/proxy;fastcgi_temp_path '+d+'/fastcgi;uwsgi_temp_path '+d+'/uwsgi;scgi_temp_path '+d+'/scgi;\n'+s+'\n}\n')
 subprocess.run([binary,'-t','-p',d,'-c',d+'/nginx.conf'],check=True)
 proc=subprocess.Popen([binary,'-p',d,'-c',d+'/nginx.conf','-g','daemon off;'],start_new_session=True)
 try:
  context=ssl.create_default_context(cafile=d+'/cert.pem')
  for i in range(60):
   try:
    req=urllib.request.Request(f'https://localhost:{https}/synthetic',headers={'X-Forwarded-For':'203.0.113.88','Host':'attacker.invalid'});response=urllib.request.urlopen(req,context=context);data=json.load(response);break
   except (OSError,urllib.error.URLError):time.sleep(.05)
  try:
   urllib.request.urlopen(f'https://localhost:{https}/synthetic',context=ssl.create_default_context());raise AssertionError('untrusted test certificate accepted')
  except urllib.error.URLError as e:assert isinstance(e.reason,ssl.SSLCertVerificationError)
  assert data=={'forwarded':'127.0.0.1','host':'localhost','proto':'https'},data
  class NoRedirect(urllib.request.HTTPRedirectHandler):
   def redirect_request(self,*a):return None
  try:urllib.request.build_opener(NoRedirect).open(urllib.request.Request(f'http://127.0.0.1:{http}/synthetic?x=1',headers={'Host':'attacker.invalid'}))
  except urllib.error.HTTPError as e:assert e.code==308;assert e.headers['Location']=='https://localhost/synthetic?x=1'
  print('PASS extracted nginx template syntax, locally trusted TLS, fixed Host/redirect, spoofed forwarded address overwritten. Synthetic loopback only; no deployment/firewall/real certificate proof.')
 finally:
  proc.send_signal(signal.SIGTERM);proc.wait(timeout=5)
server.shutdown();server.server_close()
