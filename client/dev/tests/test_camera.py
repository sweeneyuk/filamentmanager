"""The live camera pop-up on Print status."""
from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll


def frames(mock):
    return mock.requests("SOCKET", "camera_frame")


def test_camera_runs_only_while_open(open_app, page, mock):
    open_app("/")
    expect(page.get_by_role("region", name="Current print")).to_be_visible()
    assert frames(mock) == []
    page.get_by_role("button", name="View X2D camera").click()
    dialog = page.get_by_role("dialog", name="X2D camera")
    picture = dialog.get_by_role("img", name="Live view of X2D")
    expect(picture).to_be_visible()
    expect(dialog).to_contain_text("Live")
    assert len(mock.wait_for_requests("SOCKET", "camera_frame", count=4)) >= 4
    assert picture.evaluate("async (img) => { await img.decode().catch(() => {}); return img.naturalWidth; }") > 0

    dialog.get_by_role("button", name="Close").click()
    expect(dialog).to_be_hidden()
    page.wait_for_timeout(300)
    before = len(frames(mock))
    page.wait_for_timeout(500)
    assert len(frames(mock)) == before


def test_camera_error_and_retry(open_app, page, mock):
    open_app("/", scenario="camera-off")
    page.get_by_role("button", name="View X2D camera").click()
    dialog = page.get_by_role("dialog", name="X2D camera")
    expect(dialog.get_by_role("alert")).to_contain_text("Can't reach the camera.")
    mock.scenario("default")
    dialog.get_by_role("button", name="Try again").click()
    expect(dialog.get_by_role("img", name="Live view of X2D")).to_be_visible()


def test_each_printer_has_its_own_camera(open_app, page, mock):
    open_app("/", scenario="two-printers")
    page.get_by_role("button", name="View P1S camera").click()
    expect(page.get_by_role("dialog", name="P1S camera").get_by_role("img")).to_be_visible()
    assert frames(mock)[0]["body"]["printer_id"] == 2


def test_camera_fits_a_phone(open_app, page):
    open_app("/", width=390, height=844)
    page.get_by_role("button", name="View X2D camera").click()
    expect(page.get_by_role("dialog", name="X2D camera").get_by_role("img")).to_be_visible()
    assert_no_sideways_scroll(page)
