#!/usr/bin/env python3
"""Build the example team's git repository, then export it with ptk.py.

The four students (Amara, Mei, Dev, Lucas) are fictional. The repository is real:
every number in the demo is measured by ptk.py from these commits.

    python3 tools/make_demo_repo.py data/demo.json
"""
import json
import os
import subprocess
import sys
import tempfile
import textwrap

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ptk  # noqa: E402

T0 = 1_791_000_000  # fixed start so the output is reproducible
WHO = {k: (k, f"{k.lower()}@example.org") for k in ("Amara", "Mei", "Dev", "Lucas")}


def d(s):
    return textwrap.dedent(s).lstrip("\n")


def block(prefix, n, template):
    return "".join(template.format(p=prefix, i=i) for i in range(1, n + 1))


def sensor_v1():
    return d("""
        # Soil moisture sensor driver (first version)
        import time
        from statistics import median

        DRY_RAW = 3100
        WET_RAW = 1250


        def read_raw(adc, samples=9):
            values = []
            for _ in range(samples):
                values.append(adc.read())
                time.sleep(0.01)
            return median(values)


        def to_percent(raw):
            span = DRY_RAW - WET_RAW
            pct = (DRY_RAW - raw) * 100 / span
            return max(0, min(100, round(pct)))


        def calibrate(adc):
            print("Hold the probe in dry air")
            dry = read_raw(adc, samples=30)
            print("Now put the probe in water")
            wet = read_raw(adc, samples=30)
            return dry, wet


        def is_stuck(history, window=12):
            recent = history[-window:]
            return len(recent) == window and len(set(recent)) == 1
    """)


def sensor_v2():
    return d("""
        # Soil moisture sensor driver
        from collections import deque


        class MoistureSensor:
            def __init__(self, adc, dry=3100, wet=1250):
                self.adc = adc
                self.dry = dry
                self.wet = wet
                self.window = deque(maxlen=15)

            def sample(self):
                self.window.append(self.adc.read())
                ordered = sorted(self.window)
                return ordered[len(ordered) // 2]

            def percent(self):
                pct = (self.dry - self.sample()) * 100 / (self.dry - self.wet)
                return max(0, min(100, round(pct)))


        def is_stuck(history, window=12):
            recent = history[-window:]
            return len(recent) == window and len(set(recent)) == 1
    """)


def pump_v1():
    return d("""
        # Pump control with a safety cut-off
        import time

        MAX_RUN_SECONDS = 20
        COOLDOWN_SECONDS = 600


        class Pump:
            def __init__(self, relay, clock=time.monotonic):
                self.relay = relay
                self.clock = clock
                self.last_run = -COOLDOWN_SECONDS

            def can_run(self):
                return self.clock() - self.last_run >= COOLDOWN_SECONDS

            def water(self, seconds):
                if not self.can_run():
                    return 0
                seconds = min(seconds, MAX_RUN_SECONDS)
                self.relay.on()
                time.sleep(seconds)
                self.relay.off()
                self.last_run = self.clock()
                return seconds
    """)


def pump_v2():
    return pump_v1().replace(
        "        self.relay.on()\n        time.sleep(seconds)\n        self.relay.off()\n        self.last_run = self.clock()\n",
        "        self.relay.on()\n        try:\n            time.sleep(seconds)\n        finally:\n            self.relay.off()\n            self.last_run = self.clock()\n",
    )


def schedule_v1():
    return d("""
        # Decide when to water
        from datetime import datetime

        TARGET = 45
        MARGIN = 8


        def should_water(percent, now=None):
            now = now or datetime.now()
            if 11 <= now.hour <= 15:
                return False  # midday watering evaporates
            return percent < TARGET - MARGIN


        def seconds_needed(percent):
            deficit = max(0, TARGET - percent)
            return round(deficit * 0.6)
    """)


def schedule_v2():
    return d("""
        # Decide when to water
        from datetime import datetime

        PLANTS = {"basil": 55, "tomato": 60, "aloe": 25}
        MARGIN = 6


        class Planner:
            def __init__(self, plant="tomato"):
                self.target = PLANTS[plant]

            def should_water(self, percent, forecast_rain=False, now=None):
                now = now or datetime.now()
                if forecast_rain or 11 <= now.hour <= 15:
                    return False
                return percent < self.target - MARGIN

            def seconds_needed(self, percent):
                return round(max(0, self.target - percent) * 0.5)
    """)


DASH_HTML = d("""
    <!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>Greenhouse</title>
      <link rel="stylesheet" href="style.css">
    </head>
    <body>
      <header><h1>Greenhouse</h1><p id="status">Connecting</p></header>
      <main>
        <section class="card"><h2>Soil</h2><output id="soil">--</output></section>
        <section class="card"><h2>Last watering</h2><output id="last">--</output></section>
        <section class="card"><h2>Pump</h2><button id="water">Water now</button></section>
      </main>
      <script src="chart.js"></script>
    </body>
    </html>
""")
CSS = "body { font-family: system-ui; background: #f4f1ea; }\n" + block(
    "c", 22, ".{p}{i} {{ margin: {i}px; padding: {i}px; }}\n")
CHART = d("""
    const soil = document.querySelector('#soil');
    const last = document.querySelector('#last');

    async function refresh() {
      const res = await fetch('/api/state');
      const state = await res.json();
      soil.textContent = state.percent + ' %';
      last.textContent = state.lastWatered;
    }

    document.querySelector('#water').addEventListener('click', () => {
      fetch('/api/water', { method: 'POST' }).then(refresh);
    });

    setInterval(refresh, 5000);
    refresh();
""")
SERVER_V1 = d("""
    # Tiny web server for the dashboard
    import json
    from http.server import BaseHTTPRequestHandler, HTTPServer

    STATE = {"percent": 0, "lastWatered": "never"}


    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(STATE).encode())


    def serve(port=8000):
        HTTPServer(("", port), Handler).serve_forever()
""")
SERVER_V2 = SERVER_V1 + d("""


    class ApiHandler(Handler):
        pump = None

        def do_POST(self):
            if self.path != "/api/water":
                self.send_error(404)
                return
            ran = self.pump.water(5)
            self.send_response(200 if ran else 429)
            self.end_headers()
""")
MAIN_V1 = d("""
    from sensor import read_raw, to_percent
    from pump import Pump
    from schedule import should_water, seconds_needed


    def tick(adc, pump):
        percent = to_percent(read_raw(adc))
        if should_water(percent):
            pump.water(seconds_needed(percent))
        return percent
""")
MAIN_V2 = d("""
    from sensor import MoistureSensor, is_stuck
    from pump import Pump
    from schedule import Planner


    def tick(sensor, pump, planner, history):
        percent = sensor.percent()
        history.append(percent)
        if is_stuck(history):
            return "check the probe"
        if planner.should_water(percent):
            pump.water(planner.seconds_needed(percent))
        return percent
""")
TEST_PUMP = d("""
    from pump import Pump, MAX_RUN_SECONDS


    class Relay:
        def __init__(self):
            self.log = []

        def on(self):
            self.log.append("on")

        def off(self):
            self.log.append("off")


    def test_run_is_capped(monkeypatch):
        monkeypatch.setattr("time.sleep", lambda s: None)
        assert Pump(Relay(), clock=lambda: 10_000).water(999) == MAX_RUN_SECONDS


    def test_cooldown(monkeypatch):
        monkeypatch.setattr("time.sleep", lambda s: None)
        pump = Pump(Relay(), clock=lambda: 10_000)
        pump.water(5)
        assert pump.water(5) == 0
""")
README = "# Greenhouse monitor\n\nKeeps our school greenhouse watered.\n\n" + block(
    "Step", 14, "{p} {i}: see the wiring photo and follow the label.\n")
SLIDES = "# Final presentation\n\n" + block("Slide", 20, "## {p} {i}\nTalking points for the judges.\n\n")
NOTES = "# Meeting notes\n\n" + block("Item", 18, "- {p} {i}: owner and due date agreed.\n")


def history():
    """(day, author, message, {path: content}, co-author)"""
    return [
        (0, "Dev", "set up project and requirements", {"requirements.txt": "gpiozero\nrequests\n", ".gitignore": "__pycache__/\n"}, None),
        (0, "Amara", "write soil sensor driver with median filter", {"sensor.py": sensor_v1()}, None),
        (1, "Amara", "add pump control with safety cut-off", {"pump.py": pump_v1()}, None),
        (1, "Mei", "add README and wiring steps", {"README.md": README}, None),
        (2, "Dev", "main loop", {"main.py": MAIN_V1}, None),
        (2, "Amara", "watering schedule that skips midday", {"schedule.py": schedule_v1()}, None),
        (3, "Mei", "dashboard layout", {"web/index.html": DASH_HTML, "web/style.css": CSS}, None),
        (3, "Lucas", "web server for dashboard", {"server.py": SERVER_V1}, None),
        (4, "Dev", "rewrite sensor as a class", {"sensor.py": sensor_v2()}, None),
        (4, "Mei", "meeting notes week 1", {"docs/notes.md": NOTES}, None),
        (5, "Amara", "tests for pump limits", {"tests/test_pump.py": TEST_PUMP}, None),
        (5, "Lucas", "live readings on the dashboard", {"web/chart.js": CHART}, None),
        (6, "Dev", "rewrite scheduler with plant profiles", {"schedule.py": schedule_v2(), "main.py": MAIN_V2}, None),
        (6, "Mei", "presentation slides draft", {"docs/slides.md": SLIDES}, None),
        (7, "Lucas", "water-now endpoint", {"server.py": SERVER_V2}, None),
        (8, "Dev", "make pump switch off even on errors", {"pump.py": pump_v2()}, None),
        (8, "Amara", "write the user guide section", {"README.md": README + "\n## Using it\n" + block("Tip", 8, "{p} {i}: check the water tank first.\n")}, None),
        (9, "Mei", "polish slides and speaker notes", {"docs/slides.md": SLIDES.replace("Talking points", "Speaker notes")}, None),
        (9, "Amara", "meeting notes week 2", {"docs/notes.md": NOTES + block("Next", 9, "- {p} {i}: assigned.\n")}, None),
        (10, "Dev", "final sensor tuning", {"sensor.py": sensor_v2().replace("maxlen=15", "maxlen=21")}, "Lucas"),
    ]


def build(repo):
    run = lambda *a, env=None: subprocess.run(["git", "-C", repo, *a], check=True, capture_output=True, env=env)
    run("init", "-q", "-b", "main")
    for key, value in (("user.name", "demo"), ("user.email", "demo@example.org"),
                       ("commit.gpgsign", "false"), ("core.hooksPath", "/dev/null")):
        run("config", key, value)
    for i, (day, who, message, files, co) in enumerate(history()):
        for path, content in files.items():
            full = os.path.join(repo, path)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "w") as fh:
                fh.write(content)
        stamp = f"{T0 + day * 86400 + i * 600} +0000"
        name, email = WHO[who]
        env = dict(os.environ, GIT_AUTHOR_NAME=name, GIT_AUTHOR_EMAIL=email, GIT_AUTHOR_DATE=stamp,
                   GIT_COMMITTER_NAME=name, GIT_COMMITTER_EMAIL=email, GIT_COMMITTER_DATE=stamp)
        if co:
            message += "\n\nCo-authored-by: %s <%s>" % WHO[co]
        run("add", "-A", env=env)
        run("commit", "-q", "-m", message, env=env)


OFFLINE = [
    ("Amara", "took notes at the mentor meeting"),
    ("Amara", "emailed the school about greenhouse access"),
    ("Mei", "designed the poster for demo day"),
    ("Mei", "kept the team's task board up to date"),
    ("Mei", "rehearsed and gave the opening of the pitch"),
    ("Dev", "wired the relay and pump on the breadboard"),
    ("Dev", "soldered the sensor leads"),
    ("Lucas", "set up the Raspberry Pi and installed Linux"),
]


def main(out):
    with tempfile.TemporaryDirectory() as tmp:
        repo = os.path.join(tmp, "greenhouse-monitor")
        os.makedirs(repo)
        build(repo)
        data = ptk.export(repo)
    data["example"] = True
    data["me"] = data["people"].index("Amara")
    data["offline"] = [{"person": data["people"].index(p), "text": t} for p, t in OFFLINE]
    for i, c in enumerate(data["commits"]):
        c["sha"] = c["sha"][:10]
    with open(out, "w") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"wrote {out}: {len(data['commits'])} commits, {len(data['files'])} files, "
          f"{len(data['takeovers'])} takeover records")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data/demo.json")
