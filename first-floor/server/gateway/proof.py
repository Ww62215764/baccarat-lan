"""Internal nginx auth_request endpoint for the B002 TLS location only."""
import base64
import os
import re
import time
from http.server import BaseHTTPRequestHandler
from socketserver import UnixStreamServer
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

key = serialization.load_pem_private_key(open('/etc/example-edge/signing.pem','rb').read(), None)

class Proof(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        signature=self.headers.get('X-B002-Signature','')
        if self.path!='/authorize' or not re.fullmatch(r'[A-Za-z0-9+/]{512}',signature):
            self.send_response(403)
        else:
            stamp=str(int(time.time()))
            message=('B002Settle/v1\n'+stamp+'\n'+signature).encode('ascii')
            proof=key.sign(message,padding.PKCS1v15(),hashes.SHA256())
            self.send_response(204)
            self.send_header('X-B002-Edge',stamp+'.'+base64.b64encode(proof).decode())
        self.end_headers()

sock='/run/example-edge/verification.sock'
if os.path.exists(sock):os.unlink(sock)
with UnixStreamServer(sock,Proof) as server:
    os.chmod(sock,0o660)
    server.serve_forever()
