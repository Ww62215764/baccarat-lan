"""Mobile account flow through the HTTP handlers. Isolated DB and loopback only."""
import base64
import hashlib
import secrets
import threading
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory

from cryptography import x509
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import serialization
from playwright.sync_api import sync_playwright, expect


def test(folder):
    directory=Path(__file__).parent
    h=run_path(str(directory/'baccarat-hall.py'))
    pool=h['stock']['Inventory'](folder)
    h['SharedTable'].persist.__globals__['inventory']=pool
    pool.configure(dict(balance=2000,floor=1000,revision=0))
    crt,key,_=run_path(str(directory/'test-baccarat-admin.py'))['test_certificate'](folder)
    cert=x509.load_pem_x509_certificate(crt.read_bytes(),default_backend())
    spki=cert.public_key().public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
    pin=base64.b64encode(hashlib.sha256(spki).digest()).decode()
    with h['DrainingServer'](('127.0.0.1',8777),h['Hall']) as srv:
        srv.tls_context=h['admin_tls'](crt,key)
        server=threading.Thread(target=srv.serve_forever)
        server.start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch(channel='chrome',args=['--ignore-certificate-errors-spki-list='+pin])
                context=browser.new_context(viewport={'width':320,'height':568},is_mobile=True,has_touch=True)
                admin=context.new_page()
                base='https://127.0.0.1:8777'
                admin.goto(base+'/admin/inventory')
                admin.locator('#key').fill(pool.key)
                admin.get_by_role('button',name='进入后台').click()
                form=admin.locator('#new-player')
                password=secrets.token_urlsafe(16)
                form.get_by_label('账号名').fill('phone-tester')
                form.get_by_label('登录密码').fill(password)
                form.get_by_role('button').click()
                expect(form.locator('output')).to_contain_text('余额 0')
                funding=admin.locator('#credit')
                funding.get_by_label('积分',exact=True).fill('1000')
                funding.get_by_role('button',name='确认加分').click()
                expect(funding.locator('output')).to_contain_text('入账后余额 1,000')
                funding.get_by_role('button',name='查此订单').click()
                expect(funding.locator('output')).to_contain_text('已入账 1,000')
                assert not admin.evaluate('document.documentElement.scrollWidth > innerWidth')
                player=context.new_page()
                player.goto(base+'/B108/')
                expect(player.get_by_role('heading',name='玩家登录')).to_be_visible()
                player.get_by_label('账号',exact=True).fill('phone-tester')
                player.get_by_label('密码',exact=True).fill(password)
                player.get_by_role('button',name='进入游戏').click()
                player.wait_for_url(base+'/B108/')
                assert player.evaluate("fetch('/B108/api/state').then(r=>r.json()).then(x=>x.state.balance)")==1000
                player.goto(base+'/')
                expect(player.locator('#account')).to_contain_text('phone-tester')
                funding.get_by_role('button',name='新订单').click()
                funding.get_by_label('积分',exact=True).fill('1000')
                funding.get_by_role('button',name='确认加分').click()
                expect(funding.locator('output')).to_contain_text('入账后余额 2,000')
                expect(player.locator('#account')).to_contain_text('2,000',timeout=8000)
                player.get_by_role('button',name='退出账号').click()
                player.wait_for_url(base+'/login')
                assert player.evaluate("fetch('/account/me').then(r=>r.status)")==401
                browser.close()
        finally:
            srv.shutdown();server.join();pool.db.close()


if __name__=='__main__':
    with TemporaryDirectory() as tmp:
        test(Path(tmp))
    print('PASS 320x568: create zero-balance account, add and look up points, mobile login to B108, shared balance and logout.')

