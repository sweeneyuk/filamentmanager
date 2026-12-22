"""Search and filters, weighing, QR labels and scanning."""
import re

from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll

SELECT = re.compile(r"^Select spool \d+$")


def spool_boxes(page):
    return page.get_by_role("checkbox", name=SELECT)


def test_search_and_filter_spools(open_app):
    page = open_app("/inventory")
    expect(spool_boxes(page)).to_have_count(5)
    page.get_by_role("searchbox", name="Search spools").fill("teal")
    expect(spool_boxes(page)).to_have_count(1)
    expect(page.get_by_role("search")).to_contain_text("1 of 5 spools")
    page.get_by_role("button", name="Clear filters").click()
    expect(spool_boxes(page)).to_have_count(5)
    page.get_by_role("combobox", name="Location").select_option("X2D - AMS 2 Pro - Slot 4")
    expect(spool_boxes(page)).to_have_count(1)


def test_hidden_spools_are_left_out_of_bulk_actions(open_app, mock):
    page = open_app("/inventory")
    page.get_by_role("checkbox", name="Select all spools").check()
    bar = page.get_by_role("region", name="Selected spools")
    expect(bar).to_contain_text("5 spools selected")
    page.get_by_role("searchbox", name="Search spools").fill("#1")
    expect(bar).to_contain_text("1 spool selected")
    bar.get_by_role("button", name="Delete").click()
    page.get_by_role("dialog", name="Delete Selected").get_by_role("button", name="Confirm").click()
    page.wait_for_timeout(300)
    assert [r["path"] for r in mock.wait_for_requests("DELETE")] == ["/api/spools/1"]


def test_search_and_filter_prints(open_app):
    page = open_app("/archive")
    expect(page.get_by_role("article")).to_have_count(2)
    page.get_by_role("combobox", name="Result").select_option("Failed")
    expect(page.get_by_role("article")).to_have_count(1)
    expect(page.get_by_role("article", name="Bracket")).to_be_visible()
    page.get_by_role("searchbox", name="Search prints").fill("benchy")
    expect(page.get_by_text("No prints match your search.")).to_be_visible()
    page.get_by_role("button", name="Clear filters").click()
    expect(page.get_by_role("article")).to_have_count(2)


def test_weigh(open_app, mock):
    page = open_app("/inventory")
    page.get_by_role("button", name="Weigh spool 1", exact=True).click()
    dialog = page.get_by_role("dialog", name="Weigh spool 1")
    scale = dialog.get_by_role("spinbutton", name="Weight on the scale (g)")
    expect(scale).to_be_focused()
    expect(dialog.get_by_role("button", name="Save weight")).to_be_disabled()
    scale.fill("862")
    expect(dialog).to_contain_text("612 g left")
    expect(dialog).to_contain_text("The app had 691 g.")
    expect(dialog).to_contain_text("weigh it after the print ends")
    scale.press("Enter")
    expect(dialog).to_be_hidden()
    expect(page.get_by_role("status").filter(has_text="now has 612 g left")).to_be_visible()
    assert [r["body"] for r in mock.requests("POST", "/api/spools/1/weigh")] == [{"scale_weight": 862, "empty_weight": 250}]


def test_labels_for_selected_spools(open_app):
    page = open_app("/inventory")
    page.add_init_script("window.print = () => { window.__printed = (window.__printed || 0) + 1; }")
    page.reload()
    page.get_by_role("checkbox", name="Select all spools").check()
    page.get_by_role("region", name="Selected spools").get_by_role("button", name="Print labels").click()
    dialog = page.get_by_role("dialog", name="Print labels")
    expect(dialog).to_contain_text("5 labels on 1 sheet. Room for 3 more.")
    dialog.get_by_role("combobox").select_option("medium")
    expect(dialog).to_contain_text("5 labels on 2 sheets.")
    dialog.get_by_role("button", name="Print", exact=True).click()
    assert page.evaluate("window.__printed") == 1


def test_labels_print_one_sheet_per_page(open_app):
    page = open_app("/inventory")
    page.get_by_role("checkbox", name="Select all spools").check()
    page.get_by_role("region", name="Selected spools").get_by_role("button", name="Print labels").click()
    page.get_by_role("dialog", name="Print labels").get_by_role("combobox").select_option("medium")
    pdf = page.pdf(prefer_css_page_size=True)
    assert len(re.findall(rb"/Type\s*/Page\b", pdf)) == 2
    assert set(re.findall(rb"/MediaBox\s*\[([^\]]+)\]", pdf)) == {b"0 0 288 432"}


def test_scanned_label_opens_the_spool(open_app):
    page = open_app("/inventory?spool=5", width=390, height=844)
    panel = page.get_by_role("dialog", name="Bambu Lab PLA")
    expect(panel).to_contain_text("#5")
    expect(panel).to_contain_text("40 g")
    expect(panel).to_contain_text("Archived")
    assert_no_sideways_scroll(page)
    panel.get_by_role("button", name="Weigh").click()
    expect(page.get_by_role("dialog", name="Weigh spool 5")).to_be_visible()
    expect(page).to_have_url(re.compile(r"/inventory$"))


def test_scanned_label_for_a_deleted_spool(open_app):
    page = open_app("/inventory?spool=77")
    expect(page.get_by_role("dialog", name="Spool 77")).to_contain_text("isn't in the app any more")


def test_sso_returns_to_the_scanned_spool(open_app):
    page = open_app("/inventory?spool=1", scenario="sso", token=None)
    page.route("**/api/auth/oidc/login", lambda r: r.fulfill(json={"url": "/#token=test"}))
    page.get_by_role("button", name=re.compile("SSO")).click()
    expect(page.get_by_role("dialog", name="Bambu Lab PLA")).to_contain_text("#1")


def test_phone_layout(open_app):
    page = open_app("/inventory", width=390, height=844)
    expect(page.get_by_role("searchbox", name="Search spools")).to_be_visible()
    assert_no_sideways_scroll(page)
    page.goto("http://localhost:3000/archive")
    expect(page.get_by_role("searchbox", name="Search prints")).to_be_visible()
    assert_no_sideways_scroll(page)


def test_table_buttons_stay_in_view(open_app):
    page = open_app("/inventory", width=1100, height=800)
    more = page.get_by_role("button", name="More actions for spool 1")
    expect(more).to_be_visible()
    box = more.bounding_box()
    assert box["x"] + box["width"] <= 1100
    more.click()
    expect(page.get_by_role("menuitem", name="Print label")).to_be_visible()
