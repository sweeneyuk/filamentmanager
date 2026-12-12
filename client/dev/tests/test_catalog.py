"""Filament catalogue: pick a brand, line and colour in the add-spool form."""
from playwright.sync_api import expect

from conftest import assert_no_sideways_scroll
from test_spool_form import open_add


def pick(form, brand, line, colour=None):
    form.get_by_label("Catalogue brand").select_option(brand)
    form.get_by_label("Product line").select_option(label=line)
    if colour:
        form.get_by_label("Catalogue colour").select_option(value=colour)


def test_catalogue_fills_the_form(open_app, mock):
    page = open_app("/inventory")
    form = open_add(page)
    pick(form, "Bambu Lab", "PLA Matte", "Charcoal")
    expect(form.get_by_label("Brand", exact=True)).to_have_value("1")
    expect(form.get_by_label("Material", exact=True)).to_have_value("1")
    expect(form.get_by_label("Subtype")).to_have_value("Matte")
    expect(form.get_by_label("Colour name")).to_have_value("Charcoal")
    expect(form.get_by_label("Colour", exact=True)).to_have_value("#000000")
    expect(form.get_by_label("Empty weight (g)")).to_have_value("250")
    expect(form.get_by_label("Cost")).to_have_value("17.99")
    expect(form.get_by_text("Nozzle 190–230 °C, bed 35–45 °C")).to_be_visible()
    form.get_by_role("button", name="Add spool").click()
    expect(form).to_be_hidden()
    body = mock.requests("POST", "/api/spools")[0]["body"]
    assert body["color_name"] == "Charcoal" and body["subtype"] == "Matte"


def test_catalogue_adds_a_missing_brand(open_app, mock):
    page = open_app("/inventory")
    form = open_add(page)
    pick(form, "Prusament", "PETG")
    expect(form.get_by_label("Brand", exact=True)).to_have_value("99")
    brand = mock.requests("POST", "/api/brands")[0]["body"]
    assert brand["name"] == "Prusament"
    assert not mock.requests("POST", "/api/materials")


def test_catalogue_on_phone(open_app):
    page = open_app("/inventory", width=390, height=844)
    form = open_add(page)
    pick(form, "Bambu Lab", "PLA Basic", "Jade White")
    expect(form.get_by_label("Colour name")).to_have_value("Jade White")
    assert_no_sideways_scroll(page)


def test_settings_shows_catalogue_status(open_app, mock):
    page = open_app("/settings")
    page.get_by_role("tab", name="Stock and preferences").click()
    panel = page.get_by_role("tabpanel", name="Stock and preferences")
    expect(panel.get_by_text("Updated from SpoolmanDB on 12 Dec 2026")).to_be_visible()
    panel.get_by_role("button", name="Update catalogue now").click()
    expect(panel.get_by_role("button", name="Update catalogue now")).to_be_enabled()
    assert mock.requests("POST", "/api/catalog/refresh")
