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
        assert n_cards >= 5, "expected starter workouts including FTP Ladder"
        assert "FTP Ladder" in page.content(), "FTP Ladder starter missing from library"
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
        # Editor difficulty +/- (then back to 100%)
        page.click("#ed-diff-up")
        assert page.locator("#ed-diff-val").inner_text() == "105%"
        page.click("#ed-diff-down")
        assert page.locator("#ed-diff-val").inner_text() == "100%"
        shot(page, "02-editor-filled")
        page.click("#ed-save")
        page.wait_for_selector(".workout-card")
        assert "E2E Short" in page.content(), "saved workout missing from library"
        shot(page, "03-library-with-new")

        # Duplicate it, then delete the copy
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
        assert page.locator("#btn-start").is_disabled(), "start should be disabled before a source connects"
        page.click("#btn-sim")
        assert not page.locator("#btn-start").is_disabled(), "start should enable after simulator"
        page.click("#btn-start")

        # 4. Ride
        page.wait_for_selector(".screen-ride")
        page.wait_for_timeout(2500)
        shot(page, "05-ride-warm")
        p3 = page.locator("#v-3s").inner_text().strip()
        hr = page.locator("#v-hr").inner_text().strip()
        cad = page.locator("#v-cad").inner_text().strip()
        print(f"ride live: 3s={p3} hr={hr} cadence={cad}")
        assert p3 not in ("--", ""), "3s power should be live"
        assert hr not in ("--", ""), "HR should be live from simulator"
        assert cad not in ("--", ""), "cadence should be live"
        # Active rail item shows current target
        active_meta = page.locator(".rail-item[data-state='active'] .rail-meta").inner_text()
        assert "120 W" in active_meta, f"expected 120 W in active rail meta, got {active_meta!r}"
        ind_state = page.locator("#power-ind").get_attribute("data-state")
        ind_label = page.locator("#power-ind-label").inner_text()
        print(f"direction indicator: state={ind_state} label={ind_label}")
        assert ind_state in ("in", "over", "under"), f"expected an active indicator, got {ind_state!r}"

        # Live difficulty bump
        page.click("#btn-diff-up")
        assert page.locator("#diff-val").inner_text() == "105%"
        active_meta2 = page.locator(".rail-item[data-state='active'] .rail-meta").inner_text()
        assert "126 W" in active_meta2, f"expected 126 W in active rail meta, got {active_meta2!r}"
        page.click("#btn-diff-down")
        assert page.locator("#diff-val").inner_text() == "100%"
        active_meta3 = page.locator(".rail-item[data-state='active'] .rail-meta").inner_text()
        assert "120 W" in active_meta3, f"expected 120 W in active rail meta, got {active_meta3!r}"
        print("live difficulty +/-5% OK")

        # Mid-ride pairing dialog opens from the header pills
        page.click("#pill-hr")
        page.wait_for_selector("#pair-modal:not([hidden])")
        shot(page, "05b-pair-modal")
        page.click("#pair-close")
        assert page.locator("#pair-modal").is_hidden(), "pairing modal should close"
        print("pairing modal OK")

        # Pause / resume
        page.click("#btn-pause")
        page.wait_for_timeout(1100)
        elapsed_paused = page.locator("#clock-elapsed").inner_text()
        page.wait_for_timeout(600)
        assert page.locator("#clock-elapsed").inner_text() == elapsed_paused, "clock moved while paused"
        shot(page, "06-paused")
        page.click("#btn-pause")

        # Let the ride reach the ramp then the free block
        page.wait_for_timeout(3500)
        shot(page, "07-ride-mid")
        active_meta_mid = page.locator(".rail-item[data-state='active'] .rail-meta").inner_text()
        print(f"mid-ride target: {active_meta_mid}")
        page.wait_for_timeout(3500)
        assert page.locator("#power-ind").get_attribute("data-state") == "", "free ride should hide the direction indicator"
        shot(page, "08-ride-free")

        # Skip through remaining intervals to finish the ride
        for _ in range(5):
            if page.locator(".screen-ride").count() == 0:
                break
            page.click("#btn-skip")
            page.wait_for_timeout(350)

        # 5. Summary
        page.wait_for_selector(".screen-summary", timeout=15000)
        shot(page, "09-summary")
        summary_text = page.locator(".screen-summary").inner_text()
        assert "Interval compliance" in summary_text
        assert "Time in range" in summary_text
        assert "Free ride" in summary_text
        assert "Ramp" in summary_text

        # 6. Exports
        with page.expect_download() as dl:
            page.click("#sum-tcx")
        tcx = pathlib.Path(dl.value.path()).read_text()
        print(f"tcx: {len(tcx)} bytes, {tcx.count('<Trackpoint>')} trackpoints, {tcx.count('<Lap ')} laps")
        assert "<TrainingCenterDatabase" in tcx and "<Trackpoint>" in tcx and "<Watts>" in tcx
        with page.expect_download() as dl:
            page.click("#sum-json")
        ride_json = pathlib.Path(dl.value.path()).read_text()
        assert '"samples"' in ride_json and '"summary"' in ride_json and '"difficulty"' in ride_json

        # 7. History
        page.click("#nav-history")
        page.wait_for_selector(".screen-history")
        assert "E2E Short" in page.content(), "ride missing from history"
        shot(page, "10-history")
        page.locator('.history-card [data-act="view"]').first.click()
        page.wait_for_selector(".screen-summary")
        shot(page, "11-history-detail")

        browser.close()

    if errors:
        print("console errors:")
        for e in errors:
            print("  ", e)
        sys.exit(1)
    print("E2E OK")


if __name__ == "__main__":
    main()
