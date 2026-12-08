"""Exercise the admin handler over connected sockets with a disposable key and inventory."""
import datetime
import ipaddress
import json
import socket
import ssl
import threading
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory

from cryptography import x509
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID


def test_certificate(folder):
    key = rsa.generate_private_key(65537,2048,default_backend())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'isolated inventory')])
    now = datetime.datetime.utcnow()
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now-datetime.timedelta(minutes=1)).not_valid_after(now+datetime.timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),False)
            .sign(key,hashes.SHA256(),default_backend()))
    crt, pem = folder/'test.crt',folder/'test.key'
    crt.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    pem.write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    client_tls = ssl.create_default_context(cafile=str(crt))

    return crt,pem,client_tls


def test_admin(folder):
    h = run_path(str(Path(__file__).with_name('baccarat-hall.py')))
    server = object.__new__(h['DrainingServer'])
    server.server_address = ('127.0.0.1',8777)
    server.RequestHandlerClass = h['Hall']
    pool = h['stock']['Inventory'](folder)
    h['Hall'].inventory_request.__globals__['inventory'] = pool
    crt,pem,client_tls = test_certificate(folder)

    def call(path, secure=False, token='', body=None, method=None):
        left,right = socket.socketpair()
        def serve():
            with left:
                server.finish_request(left,('127.0.0.1',0))
        worker = threading.Thread(target=serve)
        worker.start()
        with right:
            sock = client_tls.wrap_socket(right,server_hostname='127.0.0.1') if secure else right
            with sock:
                data = json.dumps(body).encode() if body is not None else b''
                verb = method or ('POST' if data else 'GET')
                headers = f'{verb} {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {len(data)}\r\n'
                if token:
                    headers += f'Authorization: Bearer {token}\r\n'
                sock.sendall((headers+'\r\n').encode()+data)
                with sock.makefile('rb') as reply:
                    result = reply.read()
        worker.join()
        return int(result.split()[1]), result

    page='/admin/inventory'
    state=page+'/state'
    assert call(page)[0]==503
    server.tls_context=h['admin_tls'](crt,pem)
    assert call('/')[0]==303
    status,redirect=call(page)
    assert status==303 and b'https://127.0.0.1:8777/admin/inventory' in redirect and b'type="password"' not in redirect
    assert call(state,token=pool.key)[0]==403
    assert call(state,token=pool.key,body={'balance':10,'floor':0,'revision':0})[0]==403
    assert call(page,True)[0]==200 and call(state,True,'wrong')[0]==403
    assert call(state,True,pool.key,{'balance':2400,'floor':1200,'revision':0})[0]==200
    status,reply=call(state,True,pool.key)
    assert status==200 and json.loads(reply.split(b'\r\n\r\n',1)[1])['available']==1200
    for path,method in [('/training/','GET'),('/training/start','POST'),('/training/'+'0'*32+'/inventory','GET')]:
        assert call(path,method=method)[0]==404
    assert not (folder/'training').exists()
    pool.db.close()


if __name__=='__main__':
    with TemporaryDirectory() as d:
        test_admin(Path(d))
    print('Passed admin TLS, plaintext rejection, isolated inventory update and retired training routes.')
