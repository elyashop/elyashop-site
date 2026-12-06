import sys, subprocess, time, json, os
from playwright.sync_api import sync_playwright
ids=sys.argv[1:] or list(json.load(open('products.json')).keys())
srv=subprocess.Popen([sys.executable,"-m","http.server","8792"],cwd="/home/claude/brand",stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1)
os.makedirs('gen',exist_ok=True)
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path="/usr/bin/google-chrome"); pg=b.new_page(viewport={"width":1080,"height":1080})
    for i in ids:
      pg.goto(f"http://localhost:8792/gen.html?p={i}"); pg.wait_for_function("window.__keys"); pg.evaluate("document.fonts.ready"); pg.wait_for_load_state("networkidle"); pg.wait_for_timeout(200)
      for k in pg.evaluate("window.__keys"):
        pg.locator("#"+k).screenshot(path=f"gen/{i}__{k}.png")
    b.close()
finally: srv.terminate()
