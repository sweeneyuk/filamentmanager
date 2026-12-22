"""Shopping list, and spares on the Spools screen."""
from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll


def section(page, name):
    return page.get_by_role("region", name=name)


def test_matching_spools_are_added_up(open_app):
    page = open_app("/shopping", scenario="shopping")
    buy = section(page, "To buy")
    expect(buy.get_by_role("listitem")).to_have_count(2)
    expect(buy.get_by_role("listitem").nth(0)).to_contain_text("None left")
    teal = buy.get_by_role("listitem").filter(has_text="Teal")
    expect(teal).to_contain_text("90 g left across 2 spools")
    expect(teal.get_by_role("link")).to_have_attribute("href", "https://uk.store.bambulab.com/products/pla-basic-filament?variant=777")
    expect(buy).not_to_contain_text("White")
    expect(page.get_by_role("main")).to_contain_text("£40.00")


def test_ordered_and_back(open_app, mock):
    page = open_app("/shopping", scenario="shopping")
    page.get_by_role("button", name="Mark Bambu Lab PLA, Basic, Teal as ordered").click()
    expect(section(page, "Ordered")).to_contain_text("Teal")
    expect(section(page, "To buy")).not_to_contain_text("Teal")
    assert sorted(mock.requests("PUT", "/api/shopping")[0]["body"]["spool_ids"]) == [6, 7]
    page.get_by_role("button", name="Put Bambu Lab PLA, Basic, Teal back on the list").click()
    expect(section(page, "To buy")).to_contain_text("Teal")
    page.get_by_role("button", name="Don't buy Bambu Lab PLA, Basic, Orange again").click()
    expect(section(page, "Not buying again")).to_contain_text("Orange")


def test_missing_store_link_leads_to_the_spool(open_app):
    page = open_app("/shopping", scenario="shopping")
    page.get_by_role("link", name="Add a store link for Bambu Lab PLA, Basic, Orange").click()
    expect(page.get_by_role("dialog", name="Bambu Lab PLA")).to_contain_text("#4")


def test_spare_is_not_low_stock(open_app):
    page = open_app("/inventory", scenario="shopping", width=390, height=844)
    cards = page.get_by_role("article")
    expect(cards.filter(has_text="#3")).to_contain_text("Spare in stock")
    page.get_by_role("tab", name="Low stock").click()
    expect(cards).to_have_count(3)
    expect(cards.filter(has_text="White")).to_have_count(0)


def test_empty_fail_and_phone(open_app, page):
    open_app("/shopping", scenario="empty")
    expect(page.get_by_text("Nothing to buy right now.")).to_be_visible()
    open_app("/shopping", scenario="fail")
    expect(page.get_by_role("button", name="Try again")).to_be_visible()
    open_app("/shopping", scenario="shopping", width=390, height=844)
    expect(section(page, "To buy")).to_be_visible()
    assert_no_sideways_scroll(page)
