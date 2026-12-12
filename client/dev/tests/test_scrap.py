"""Scrap saver (Task 10)."""
from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll


def spool_buttons(page):
    return page.get_by_role("region", name="Near-empty spools").get_by_role("button")


def model(page, name):
    return page.get_by_role("listitem").filter(has=page.get_by_role("heading", name=name))


def my_models(page):
    page.get_by_role("tab", name="My models").click()


def idea(page, name):
    return page.get_by_role("list", name="Print ideas").get_by_role("listitem").filter(
        has=page.get_by_role("heading", name=name, exact=True))


def test_lists_only_scrap_spools(open_app):
    page = open_app("/scrap-saver")
    buttons = spool_buttons(page)
    expect(buttons).to_have_count(2)
    expect(buttons.nth(0)).to_contain_text("White")
    expect(page.get_by_role("button", name="Teal", exact=False)).to_contain_text("60.0 g")


def test_archived_spools_are_hidden(open_app):
    # Green is archived with 40 g left, so it would qualify if it were active.
    page = open_app("/scrap-saver")
    expect(spool_buttons(page)).to_have_count(2)
    expect(page.get_by_role("region", name="Near-empty spools")).not_to_contain_text("Green")


def test_ideas_filter_by_selected_spool(open_app):
    page = open_app("/scrap-saver")
    expect(idea(page, "Large flexi dinosaur")).to_be_visible()
    page.get_by_role("button", name="White", exact=False).click()  # 50 g left
    expect(page.get_by_text("Showing what fits in 50.0 g")).to_be_visible()
    expect(idea(page, "Large flexi dinosaur")).to_have_count(0)
    expect(idea(page, "Articulated lizard")).to_have_count(0)  # 45 g plus margin is too much
    expect(idea(page, "Fidget egg")).to_be_visible()
    expect(idea(page, "Flexi fish")).to_contain_text("Enough for 4")
    expect(page.get_by_text("bigger ideas need more filament")).to_be_visible()


def test_idea_kind_filter(open_app):
    page = open_app("/scrap-saver")
    page.get_by_role("button", name="Toys").click()
    expect(page.get_by_role("button", name="Toys")).to_have_attribute("aria-pressed", "true")
    expect(idea(page, "Flexi fish")).to_have_count(0)
    expect(idea(page, "Whistle")).to_be_visible()


def test_idea_search_links(open_app):
    page = open_app("/scrap-saver")
    expect(page.get_by_role("link", name="Find Flexi fish on MakerWorld")).to_have_attribute(
        "href", "https://makerworld.com/en/search/models?keyword=flexi%20fish")
    expect(page.get_by_role("link", name="Find Flexi fish on Printables")).to_have_attribute("target", "_blank")


def test_selecting_marks_models_that_do_not_fit(open_app):
    page = open_app("/scrap-saver")
    my_models(page)
    teal = page.get_by_role("button", name="Teal", exact=False)
    teal.click()
    expect(teal).to_have_attribute("aria-pressed", "true")
    expect(model(page, "Coaster")).to_have_attribute("data-fits", "false")
    expect(model(page, "Coaster")).to_contain_text("Not enough filament")
    expect(model(page, "Keychain")).to_have_attribute("data-fits", "true")
    teal.click()
    expect(teal).to_have_attribute("aria-pressed", "false")
    expect(model(page, "Coaster")).to_have_attribute("data-fits", "true")


def test_add_model(open_app, mock):
    page = open_app("/scrap-saver")
    page.get_by_role("button", name="Add model").click()
    dialog = page.get_by_role("dialog", name="Add model")
    dialog.get_by_label("Name").fill("Clip")
    dialog.get_by_label("Weight (g)").fill("12.5")
    dialog.get_by_label("URL").fill("https://example.com/clip")
    dialog.get_by_label("Description").fill("Cable clip")
    dialog.get_by_role("button", name="Add model").click()
    expect(dialog).to_be_hidden()
    expect(page.get_by_role("tab", name="My models")).to_have_attribute("aria-selected", "true")
    body = mock.requests("POST", "/api/scrapsaver/models")[0]["body"]
    assert body == {"name": "Clip", "weight_g": "12.5", "url": "https://example.com/clip", "description": "Cable clip"}


def test_delete_asks_first(open_app, mock):
    page = open_app("/scrap-saver")
    my_models(page)
    model(page, "Keychain").get_by_role("button", name="Delete Keychain").click()
    dialog = page.get_by_role("dialog", name="Delete model")
    expect(dialog).to_be_visible()
    assert mock.requests("DELETE") == []
    dialog.get_by_role("button", name="Confirm").click()
    expect(dialog).to_be_hidden()
    page.wait_for_timeout(200)
    assert [r["path"] for r in mock.requests("DELETE")] == ["/api/scrapsaver/models/1"]


def test_external_link(open_app):
    page = open_app("/scrap-saver")
    my_models(page)
    expect(page.get_by_role("link", name="Open Keychain")).to_have_attribute("href", "https://example.com/keychain")


def test_empty(open_app):
    page = open_app("/scrap-saver", scenario="empty")
    expect(page.get_by_text("No spools under 100 g")).to_be_visible()
    expect(idea(page, "Flexi fish")).to_be_visible()
    my_models(page)
    expect(page.get_by_text("You have no saved models yet")).to_be_visible()


def test_fail(open_app):
    page = open_app("/scrap-saver", scenario="fail")
    expect(page.get_by_role("button", name="Try again")).to_be_visible()


def test_phone(open_app):
    page = open_app("/scrap-saver", width=390, height=844)
    expect(page.get_by_role("button", name="Teal", exact=False)).to_be_visible()
    assert_no_sideways_scroll(page)
