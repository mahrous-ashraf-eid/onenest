# Isolated proxy fault proof. Synthetic callback only, no app/account/deployment.
import pathlib,tempfile,subprocess,socket,ssl,urllib.request,urllib.error,time,os,signal
root=pathlib.Path(__file__).resolve().parent.parent
binary=os.environ.get('NGINX_BIN','nginx')
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
http,https,dead=port(),port(),port()
marker='SYNTHETIC_CALLBACK_SECRET_293'
with tempfile.TemporaryDirectory(prefix='callback-log-293-') as d:
 p=pathlib.Path(d);subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',d+'/key.pem','-out',d+'/cert.pem','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 s=(root/'deploy/nginx.conf.example').read_text().replace('CHANGE_ME_DOMAIN','localhost').replace('listen 80;',f'listen 127.0.0.1:{http};').replace('listen [::]:80;','').replace('listen 443 ssl;',f'listen 127.0.0.1:{https} ssl;').replace('listen [::]:443 ssl;','').replace('/etc/onenest/tls/fullchain.pem',d+'/cert.pem').replace('/etc/onenest/tls/privkey.pem',d+'/key.pem').replace('/var/log/nginx/onenest-error.log',d+'/error.log').replace('127.0.0.1:8787','127.0.0.1:'+str(dead))
 (p/'nginx.conf').write_text('pid '+d+'/nginx.pid;\nerror_log '+d+'/global-error.log;\nevents{}\nhttp{access_log '+d+'/fallback-access.log;client_body_temp_path '+d+'/body;proxy_temp_path '+d+'/proxy;fastcgi_temp_path '+d+'/fastcgi;uwsgi_temp_path '+d+'/uwsgi;scgi_temp_path '+d+'/scgi;\n'+s+'\n}\n')
 subprocess.run([binary,'-t','-p',d,'-c',d+'/nginx.conf'],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 proc=subprocess.Popen([binary,'-p',d,'-c',d+'/nginx.conf','-g','daemon off;'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
 try:
  context=ssl.create_default_context(cafile=d+'/cert.pem')
  for i in range(80):
   try:urllib.request.urlopen(f'https://localhost:{https}/health/live',context=context)
   except urllib.error.HTTPError as e:
    assert e.code==502;break
   except urllib.error.URLError:time.sleep(.05)
  else:raise AssertionError('proxy did not become ready')
  for path in ['/connect/callback/instagram-login?code='+marker+'&state='+marker,'/connect/callback/facebook-business?error=access_denied&state='+marker]:
   try:urllib.request.urlopen(f'https://localhost:{https}'+path,context=context)
   except urllib.error.HTTPError as e:assert e.code==502
   else:raise AssertionError('dead upstream did not fail')
  class NoRedirect(urllib.request.HTTPRedirectHandler):
   def redirect_request(self,*a):return None
  for flow in ['facebook-business','instagram-login']:
   try:urllib.request.build_opener(NoRedirect).open(f'http://127.0.0.1:{http}/connect/callback/{flow}?code={marker}&state={marker}')
   except urllib.error.HTTPError as e:
    assert e.code==400
    assert e.headers.get('Location') is None,'HTTP callback material redirected'
   else:raise AssertionError('HTTP callback not rejected')
 finally:
  proc.send_signal(signal.SIGTERM);out,err=proc.communicate(timeout=5)
 logs=b'\n'.join(x.read_bytes() for x in p.glob('*.log'))+out+err
 assert b'/health/live' in logs,'ordinary upstream failure diagnostics unexpectedly lost'
 assert marker.encode() not in logs,'callback query leaked in proxy failure log'
 print('PASS invalid HTTP callbacks400without redirect; callback query absent in scoped proxy failure logs; ordinary upstream failure remains logged. Local extracted template and dead loopback upstream only; no deployment/CDN/APM/global-crash log guarantee.')
