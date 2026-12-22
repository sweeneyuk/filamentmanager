"""Analytics."""
from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll


def tile(page, label):
    return page.locator(".ui-stat").filter(has=page.get_by_text(label, exact=True))


def region(page, name):
    return page.get_by_role("region", name=name)


def test_tiles(open_app):
    page = open_app("/analytics")
    expect(tile(page, "Prints")).to_contain_text("2")
    expect(tile(page, "Print time")).to_contain_text("1.5 h")
    expect(tile(page, "Filament used")).to_contain_text("42 g")
    expect(tile(page, "Cost")).to_contain_text("£1.36")
    expect(tile(page, "Finished")).to_contain_text("50%")
    expect(tile(page, "Finished")).to_contain_text("1 of 2 prints")


def test_period_changes_everything(open_app):
    page = open_app("/analytics")
    expect(page.get_by_role("tab", name="12 months")).to_have_attribute("aria-selected", "true")
    page.get_by_role("tab", name="30 days").click()
    expect(tile(page, "Prints")).to_contain_text("1")
    expect(region(page, "What you use most")).not_to_contain_text("PETG")
    expect(region(page, "Usage over time")).to_contain_text("Filament used each day")


def test_chart_switches_measure(open_app):
    page = open_app("/analytics")
    page.get_by_role("tab", name="30 days").click()
    chart = region(page, "Usage over time")
    expect(chart.locator(".an-chart__slot")).to_have_count(30)
    expect(chart.locator(".an-chart__picked")).to_contain_text("30 g")
    chart.get_by_role("tab", name="Cost").click()
    expect(chart.locator(".an-chart__picked")).to_contain_text("£0.63")
    chart.locator(".an-chart__slot").first.hover()
    expect(chart.locator(".an-chart__picked")).to_contain_text("£0.00")
    expect(chart.get_by_role("table")).to_contain_text("£0.63")


def test_cards(open_app):
    page = open_app("/analytics")
    used = region(page, "What you use most")
    expect(used.get_by_role("listitem").nth(0)).to_contain_text("Bambu Lab PLA Basic, Dark Red")
    expect(used.get_by_role("listitem").nth(0)).to_contain_text("30 g")
    ends = region(page, "How your prints end")
    expect(ends).to_contain_text("Failed 1")
    expect(ends).to_contain_text("Spaghetti")
    expect(ends).to_contain_text("used 12 g of filament")
    money = region(page, "Where the money goes")
    expect(money).to_contain_text("Filament £1.32")
    expect(money).to_contain_text("Electricity £0.04")
    expect(money).to_contain_text("£0.73")
    expect(region(page, "Biggest prints").get_by_role("listitem").nth(0)).to_contain_text("Benchy")


def test_refetch_on_archive_event(open_app, mock):
    page = open_app("/analytics")
    expect(tile(page, "Prints")).to_contain_text("2")
    with page.expect_response("**/api/analytics"):
        mock.emit("archive_deleted", {"id": 2})


def test_empty(open_app):
    page = open_app("/analytics", scenario="empty")
    expect(page.get_by_text("No finished prints yet")).to_be_visible()


def test_fail(open_app):
    page = open_app("/analytics", scenario="fail")
    expect(page.get_by_role("button", name="Try again")).to_be_visible()


def test_phone(open_app):
    page = open_app("/analytics", width=390, height=844)
    expect(tile(page, "Prints")).to_be_visible()
    for period in ["30 days", "3 months", "All time"]:
        page.get_by_role("tab", name=period).click()
        assert_no_sideways_scroll(page)
