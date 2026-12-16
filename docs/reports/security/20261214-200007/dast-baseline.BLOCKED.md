# DAST — BLOCKED (2026-12-14 20:00 run)

- Tool: ZAP baseline (`zaproxy/zap-stable` via Docker, or `zap.sh`)
- Reason: image pull failed 3 times from mirror (`cloudfront-docker-cf.mrs.1ms.run`)
  on the same ~625 MB layer: `short read: expected 625817364 bytes but got 499490328: unexpected EOF`
  / `failed to copy: httpReadSeeker ... EOF`. No local `zap.sh`. Network to mirror unstable.
- Note: a real authenticated DAST also needs a login session (JSESSIONID + XSRF-TOKEN).
- Status: **BLOCKED does NOT mean "no vulnerability"**. Re-run when the image can be pulled:
  `docker run --rm -v <out>:/zap/wrk/:rw -t zaproxy/zap-stable zap-baseline.py -t http://127.0.0.1:8080/ -r dast-baseline.html -J dast-baseline.json`
