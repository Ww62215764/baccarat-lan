"""Durable receipts for the overseas B002 pilot. All amounts are minor units."""
import base64
import re
import subprocess
import json
from contextlib import contextmanager


@contextmanager
def write(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def install(db):
    db.execute("""CREATE TABLE IF NOT EXISTS b002_receipts (
        company_ref TEXT PRIMARY KEY, round_key TEXT NOT NULL, market TEXT NOT NULL,
        held INTEGER NOT NULL, stake INTEGER NOT NULL, result TEXT, payout INTEGER,
        CHECK(held=9800 AND stake=1000),
        CHECK((result IS NULL)=(payout IS NULL)),
        CHECK(payout IS NULL OR payout>=0))""")


def accept(db, ref, round_key, market, held, stake):
    # The caller supplies the authenticated company order and the engine's round.
    if not re.fullmatch(r"BH[0-9a-f]{30}",ref) or not round_key or not market or (held, stake) != (9800, 1000):
        raise ValueError("invalid B002 pilot wager")
    values = (ref, round_key, market, held, stake)
    with write(db):
        db.execute("""INSERT INTO b002_receipts(company_ref,round_key,market,held,stake)
                      VALUES(?,?,?,?,?) ON CONFLICT(company_ref) DO NOTHING""", values)
        stored = db.execute("""SELECT company_ref,round_key,market,held,stake
                               FROM b002_receipts WHERE company_ref=?""", (ref,)).fetchone()
        if tuple(stored) != values:
            raise ValueError("conflicting wager on original order")


def record_result(db, ref, round_key, outcome, payout):
    if type(payout) is not int or payout < 0 or not outcome:
        raise ValueError("invalid final result")
    result = json.dumps(outcome, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    with write(db):
        row = db.execute("""SELECT result,payout FROM b002_receipts
                            WHERE company_ref=? AND round_key=?""", (ref, round_key)).fetchone()
        if row is None:
            raise ValueError("unmatched round")
        if row[0] is None:
            db.execute("UPDATE b002_receipts SET result=?,payout=? WHERE company_ref=?",
                       (result, payout, ref))
        elif tuple(row) != (result, payout):
            raise ValueError("conflicting final result")


def signed_receipt(db, ref, key_path):
    if not re.fullmatch(r"BH[0-9a-f]{30}",ref):
        raise ValueError("not a company order")
    row = db.execute("""SELECT round_key,market,held,stake,result,payout
                        FROM b002_receipts WHERE company_ref=?""", (ref,)).fetchone()
    if row is None or row[4] is None:
        raise ValueError("round has no durable final result")
    round_key, market, held, stake, result, payout = row
    payload = dict(version=1, ledger="company", region="overseas", member="900000001", table="B002",
                   ref=ref, round=round_key, market=market, held=held, stake=stake,
                   outcome=json.loads(result), payout=payout, returned=held-stake+payout)
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    signature=subprocess.run(["openssl","dgst","-sha256","-sign",str(key_path)],input=raw,
                             capture_output=True,check=True).stdout
    return raw,base64.b64encode(signature).decode("ascii")
