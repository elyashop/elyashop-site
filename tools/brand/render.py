import sys, subprocess, time
from playwright.sync_api import sync_playwright
srv=subprocess.Popen([sys.executable,"-m","http.server","8791"],cwd="/home/claude/brand",stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1)
try:
  with sync_playwright() as p:
    b=p.chromium.launch(executable_path="/usr/bin/google-chrome"); pg=b.new_page(viewport={"width":1080,"height":1080})
    for c in sys.argv[1:]:
      pg.goto(f"http://localhost:8791/cards.html?c={c}"); pg.wait_for_load_state("networkidle"); pg.evaluate("document.fonts.ready"); pg.wait_for_timeout(300)
      for k in ["hero","features","dims","wiring","lineup","intro","outro","main","v1","v2","v3","v4"]:
        pg.locator("#"+k).screenshot(path=f"out/{c}-{k}.png")
    b.close()
finally: srv.terminate()
