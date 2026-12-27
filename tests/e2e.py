"""Browser smoke test: editor -> library -> simulator ride -> summary -> history -> exports.
Run from repo root:  python3 tests/e2e.py
Needs: a static server on :8765 (python3 -m http.server 8765) and Google Chrome.
Screenshots land in tests/screens/.
"""

import pathlib
import sys

from playwright.sync_api import sync_playwright

BASE = "http://localhost:8765/"
SHOTS = pathlib.Path(__file__).parent / "screens"
SHOTS.mkdir(exist_ok=True)


def shot(page, name):
    page.screenshot(path=str(SHOTS / f"{name}.png"), full_page=True)
    print(f"  screenshot {name}.png")


def set_row(page, row, label, m, s, kind, v1=None, v2=None, repeat=None):
    row.locator(".ed-label").fill(label)
    row.locator(".ed-min").fill(m)
    row.locator(".ed-sec").fill(s)
    row.locator(".ed-kind").select_option(kind)
    if v1 is not None:
        row.locator(".ed-v1").fill(str(v1))
    if v2 is not None:
        row.locator(".ed-v2").fill(str(v2))
    if repeat is not None:
        row.locator(".ed-repeat").fill(str(repeat))


def wait_for_state(page, state, timeout=12000):
    """Wait until #power-ind data-state matches the given value."""
    page.wait_for_function(
        f"document.getElementById('power-ind')?.dataset?.state === {repr(state)}",
        timeout=timeout,
    )


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        ctx = browser.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
        page = ctx.new_page()
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))

        # 1. Library
        page.goto(BASE)
        page.wait_for_selector(".workout-card")
        n_cards = page.locator(".workout-card").count()
        print(f"library: {n_cards} starter workouts")
        assert n_cards >= 5, "expected starter workouts"
        assert "FTP Ladder" in page.content(), "FTP Ladder starter missing"
        shot(page, "01-library")

        # 2. Editor: steady + ramp + free, 14 s total
        page.click("#new-workout")
        page.wait_for_selector("#ed-name")
        page.fill("#ed-name", "E2E Short")
        rows = page.locator("#ed-list > .editor-row")
        assert rows.count() == 3
        set_row(page, rows.nth(0), "Warm", "0", "4", "pct", 60)
        set_row(page, rows.nth(1), "Ramp", "0", "4", "rampW", 100, 150)
        set_row(page, rows.nth(2), "Free", "0", "3", "free", repeat=2)
        page.wait_for_timeout(100)
        page.click("#ed-diff-up")
        assert page.locator("#ed-diff-val").inner_text() == "105%"
        page.click("#ed-diff-down")
        assert page.locator("#ed-diff-val").inner_text() == "100%"
        shot(page, "02-editor-filled")
        page.click("#ed-save")
        page.wait_for_selector(".workout-card")
        assert "E2E Short" in page.content()
        shot(page, "03-library-with-new")

        # Duplicate + delete copy
        card = page.locator(".workout-card", has_text="E2E Short").first
        card.locator('[data-act="duplicate"]').click()
        page.wait_for_selector(".workout-card:has-text('E2E Short (copy)')")
        copy_card = page.locator(".workout-card", has_text="E2E Short (copy)")
        page.once("dialog", lambda d: d.accept())
        copy_card.locator('[data-act="delete"]').click()
        page.wait_for_timeout(200)
        assert page.locator(".workout-card", has_text="E2E Short (copy)").count() == 0
        print("duplicate + delete copy OK")

        # 3. Connect screen via simulator
        card = page.locator(".workout-card", has_text="E2E Short").first
        card.locator('[data-act="ride"]').click()
        page.wait_for_selector("#btn-sim")
        shot(page, "04-connect")
        assert page.locator("#btn-start").is_disabled(), "start should be disabled before source connects"
        page.click("#btn-sim")
        assert not page.locator("#btn-start").is_disabled(), "start should enable after simulator"
        page.click("#btn-start")

        # 4. Ride screen
        page.wait_for_selector(".screen-ride")
        # Wait for first live data point
        page.wait_for_function("document.getElementById('v-3s')?.textContent?.trim() !== '--'", timeout=5000)
        shot(page, "05-ride-warm")
        p3 = page.locator("#v-3s").inner_text().strip()
        hr = page.locator("#v-hr").inner_text().strip()
        cad = page.locator("#v-cad").inner_text().strip()
        print(f"ride live: 3s={p3} hr={hr} cadence={cad}")
        assert p3 not in ("--", ""), "3s power should be live"
        assert hr not in ("--", ""), "HR should be live from simulator"
        assert cad not in ("--", ""), "cadence should be live"

        # Active rail shows warm target
        active_meta = page.locator(".rail-item[data-state='active'] .rail-meta").inner_text()
        assert "120 W" in active_meta, f"expected 120 W in active rail meta, got {active_meta!r}"

        # Direction indicator active during structured interval
        ind_state = page.locator("#power-ind").get_attribute("data-state")
        assert ind_state in ("in", "over", "under"), f"expected an active indicator, got {ind_state!r}"
        print(f"direction indicator: state={ind_state} OK")

        # Live difficulty bump
        page.click("#btn-diff-up")
        assert page.locator("#diff-val").inner_text() == "105%"
        active_meta2 = page.locator(".rail-item[data-state='active'] .rail-meta").inner_text()
        assert "126 W" in active_meta2, f"expected 126 W after bump, got {active_meta2!r}"
        page.click("#btn-diff-down")
        assert page.locator("#diff-val").inner_text() == "100%"
        print("live difficulty +/-5% OK")

        # Panel layout: End ride on the right, 3s/avg toggle, difficulty ctl
        assert page.locator("#btn-end").is_visible(), "End ride button missing"
        assert page.locator("#btn-view-3s").is_visible(), "3s toggle missing"
        assert page.locator("#btn-diff-up").is_visible(), "difficulty + missing"
        print("panel layout OK")

        # Pair modal opens from HR pill (z-index fix: ride screen must be above topbar)
        page.click("#pill-hr")
        page.wait_for_selector("#pair-modal:not([hidden])")
        shot(page, "05b-pair-modal")
        page.click("#pair-close")
        assert page.locator("#pair-modal").is_hidden(), "pairing modal should close"
        print("pairing modal OK")

        # Spacebar pauses — even when a button has focus
        page.click("#btn-skip")  # give skip button focus
        page.keyboard.press("Space")
        page.wait_for_timeout(300)
        assert page.locator("#banner").is_visible(), "banner should appear after Space pause"
        elapsed_a = page.locator("#clock-elapsed").inner_text()
        page.wait_for_timeout(700)
        assert page.locator("#clock-elapsed").inner_text() == elapsed_a, "clock moved while Space-paused"
        shot(page, "06-space-paused")
        page.keyboard.press("Space")
        page.wait_for_timeout(200)
        print("spacebar pause OK")

        # Pause / resume via button
        page.click("#btn-pause")
        page.wait_for_timeout(800)
        elapsed_b = page.locator("#clock-elapsed").inner_text()
        page.wait_for_timeout(600)
        assert page.locator("#clock-elapsed").inner_text() == elapsed_b, "clock moved while paused"
        shot(page, "07-paused")
        page.click("#btn-pause")

        # Wait for ramp segment
        page.wait_for_function(
            "document.querySelector('.rail-item[data-state=\"active\"] .rail-name')?.textContent === 'Ramp'",
            timeout=12000,
        )
        shot(page, "08-ride-ramp")
        print("ramp segment reached")

        # Wait for free ride segment — indicator clears to ""
        # label text may include a repeat badge ("Free 1/2"), so use startsWith
        page.wait_for_function(
            "document.querySelector('.rail-item[data-state=\"active\"] .rail-name')?.textContent?.startsWith('Free')",
            timeout=12000,
        )
        page.wait_for_timeout(200)
        ind_state_free = page.locator("#power-ind").get_attribute("data-state")
        assert ind_state_free == "", f"free ride should clear indicator, got {ind_state_free!r}"
        shot(page, "09-ride-free")
        print("free ride indicator cleared OK")

        # End ride modal — Save path
        page.click("#btn-end")
        page.wait_for_selector(".end-ride-card", timeout=5000)
        shot(page, "10-end-modal")
        assert page.locator("#end-save").is_visible(), "Save ride button missing"
        assert page.locator("#end-discard").is_visible(), "Discard button missing"
        print("end-ride modal OK")
        page.click("#end-save")

        # 5. Summary (auto-appear after FTP/HR modal if any, then click skip/update)
        # Handle optional FTP/HR suggestion overlay
        page.wait_for_timeout(500)
        if page.locator("#modal-skip").is_visible():
            page.click("#modal-skip")
        if page.locator("#modal-update").is_visible():
            page.click("#modal-skip")

        page.wait_for_selector(".screen-summary", timeout=15000)
        shot(page, "11-summary")
        summary_text = page.locator(".screen-summary").inner_text()
        assert "Interval compliance" in summary_text
        assert "Time in range" in summary_text
        print("summary OK")

        # 6. Exports
        with page.expect_download() as dl:
            page.click("#sum-tcx")
        tcx = pathlib.Path(dl.value.path()).read_text()
        print(f"tcx: {len(tcx)} bytes, {tcx.count('<Trackpoint>')} trackpoints")
        assert "<TrainingCenterDatabase" in tcx and "<Trackpoint>" in tcx and "<Watts>" in tcx
        with page.expect_download() as dl:
            page.click("#sum-json")
        ride_json = pathlib.Path(dl.value.path()).read_text()
        assert '"samples"' in ride_json and '"summary"' in ride_json
        print("exports OK")

        # 7. History
        page.click("#nav-history")
        page.wait_for_selector(".screen-history")
        assert "E2E Short" in page.content()
        shot(page, "12-history")
        page.locator('.history-card [data-act="view"]').first.click()
        page.wait_for_selector(".screen-summary")
        shot(page, "13-history-detail")
        print("history OK")

        browser.close()

    if errors:
        print("console errors:")
        for e in errors:
            print("  ", e)
        sys.exit(1)
    print("\nE2E OK")


if __name__ == "__main__":
    main()
