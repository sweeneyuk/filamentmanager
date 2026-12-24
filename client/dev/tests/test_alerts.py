"""Spool warnings on Print status, and turning alerts on in Settings."""
from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll

# A browser that allows alerts, without a real push service behind it.
FAKE_PUSH = """(() => {
  let sub = null;
  const make = () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', options: {},
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: async () => { sub = null; return true; } });
  const registration = { active: { scriptURL: location.origin + '/push-sw.js' }, unregister: async () => true,
    pushManager: { getSubscription: async () => sub, subscribe: async () => (sub = make()) } };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
    getRegistrations: async () => [registration], register: async () => registration, ready: Promise.resolve(registration) } });
  window.PushManager = window.PushManager || function () {};
  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'default' });
  Notification.requestPermission = async () => window.__answer || 'granted';
})()"""


def open_alerts(page):
    page.get_by_role("tab", name="Alerts").click()
    return page.get_by_role("tabpanel", name="Alerts")


def test_spool_warnings_show(open_app):
    page = open_app("/", scenario="spool-short")
    hero = page.get_by_role("region", name="Current print")
    expect(hero).to_contain_text("Dark Red PLA will run out, about 40 g short.")
    expect(hero).to_contain_text("AMS 2 Pro slot 4 has 691 g left and this print needs 731 g.")
    expect(hero).to_contain_text("Black PLA will run out. AMS 2 Pro slot 2 has a match")


def test_spool_warnings_fit_a_phone(open_app):
    page = open_app("/", scenario="spool-short", width=390, height=844)
    expect(page.get_by_role("region", name="Current print")).to_contain_text("40 g short")
    assert_no_sideways_scroll(page)


def test_turn_alerts_on_test_and_off(open_app, page, mock):
    page.add_init_script(FAKE_PUSH)
    open_app("/settings")
    panel = open_alerts(page)
    panel.get_by_role("button", name="Turn on alerts on this device").click()
    devices = panel.get_by_role("list", name="Devices with alerts on")
    expect(devices).to_contain_text("This device")
    expect(panel.get_by_role("button", name="Turn on alerts")).to_have_count(0)
    body = mock.requests("POST", "/api/push/devices")[0]["body"]
    assert body["subscription"]["keys"] == {"p256dh": "p", "auth": "a"}
    assert "Chrome" in body["name"]

    panel.get_by_role("button", name="Send a test alert").click()
    expect(page.get_by_role("status")).to_contain_text(["Test alert sent"])
    panel.get_by_role("button", name="Stop alerts on").click()
    expect(devices).to_have_count(0)
    expect(panel.get_by_role("button", name="Turn on alerts on this device")).to_be_visible()
    assert mock.requests("DELETE")[0]["path"] == "/api/push/devices/1"


def test_permission_refused(open_app, page, mock):
    page.add_init_script(FAKE_PUSH + "; window.__answer = 'denied';")
    open_app("/settings")
    open_alerts(page).get_by_role("button", name="Turn on alerts on this device").click()
    expect(page.get_by_role("dialog")).to_contain_text("needs your permission")
    assert mock.requests("POST", "/api/push/devices") == []


def test_switch_one_alert_off(open_app, mock):
    page = open_app("/settings")
    panel = open_alerts(page)
    finished = panel.get_by_label("A print finishes")
    expect(finished).to_be_checked()
    finished.uncheck()
    panel.get_by_role("button", name="Save").click()
    expect(page.get_by_role("status")).to_contain_text("Settings saved")
    assert mock.requests("POST", "/api/settings")[0]["body"]["alert_finished"] == "false"


def test_switch_camera_picture_off(open_app, mock):
    page = open_app("/settings")
    panel = open_alerts(page)
    picture = panel.get_by_label("Add a camera picture to alerts")
    expect(picture).to_be_checked()
    picture.uncheck()
    panel.get_by_role("button", name="Save").click()
    expect(page.get_by_role("status")).to_contain_text("Settings saved")
    assert mock.requests("POST", "/api/settings")[0]["body"]["alert_snapshot"] == "false"
