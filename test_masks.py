from pathlib import Path
from io import BytesIO
import base64
import json
from PIL import Image
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent
RED = (220, 22, 33)
WHITE = (255, 255, 255)
buf = BytesIO()
Image.new('RGB', (300, 300), RED).save(buf, format='PNG')
legacy = dict(rows=[dict(h=1, cells=[dict(w=1, imgId='red')])], images=[dict(id='red', name='red.png', w=300, h=300, url='data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode())])

def upload(page, project):
    page.locator('#fileProj').set_input_files(dict(name='project.json', mimeType='application/json', buffer=json.dumps(project).encode()))
    if project['images']:
        page.wait_for_function("imgCache.get('red')?.naturalWidth === 300")

def pt(page, x, y):
    return page.evaluate('([x,y]) => [view.ox + x*view.zoom, view.oy + y*view.zoom + canvas.getBoundingClientRect().top]', [x,y])

def move(page,x,y):
    page.mouse.move(*pt(page,x,y), steps=3)

def click(page,x,y):
    page.mouse.click(*pt(page,x,y))

def export(page):
    with page.expect_download() as d:
        page.locator('#btnExport2').click()
    with Image.open(d.value.path()) as im:
        assert im.size == (2150,3035)
        assert abs(im.info['dpi'][0]-300) < .1
        return im.convert('RGB')

def pixel(im,x,y):
    return im.getpixel((round(x*300/25.4),round(y*300/25.4)))

with sync_playwright() as p:
    browser = p.chromium.launch(channel='msedge', headless=True)
    page = browser.new_page(viewport={'width':1440,'height':960})
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.goto((ROOT/'index.html').as_uri())
    expect(page.locator('#canvas')).to_be_visible()
    assert pixel(export(page), 90,50) == WHITE, 'empty frame must not export guides or placeholder'
    upload(page, legacy)
    assert pixel(export(page), 40,60) == RED, 'legacy project with no mask'

    page.locator('#btnToolLasso').click()
    move(page,40,60); page.mouse.down()
    for x,y in [(145,60),(145,185),(40,185),(40,60)]: move(page,x,y)
    page.mouse.up()
    expect(page.locator('#maskKeep')).to_be_enabled()
    page.locator('#maskKeep').click()
    im = export(page)
    assert pixel(im,90,100) == RED and pixel(im,30,100) == WHITE
    page.locator('#btnUndo').click()
    assert pixel(export(page),30,100) == RED
    page.locator('#btnRedo').click()
    assert pixel(export(page),30,100) == WHITE
    assert page.evaluate("!dump().includes('base64') && S.images[0].url.includes('base64')")

    click(page,92,120)
    page.locator('[data-act=maskRemove]').click()
    page.locator('#btnToolPen').click()
    click(page,51,72)
    move(page,128,72); page.mouse.down(); move(page,146,89); page.mouse.up()
    click(page,128,172)
    click(page,51,172)
    click(page,51,72)
    expect(page.locator('#maskHide')).to_be_enabled()
    page.locator('#maskHide').click()
    assert page.evaluate('S.rows[0].cells[0].mask.nodes.some(n => Math.abs(n.du || 0) > .005)')
    im = export(page)
    assert pixel(im,90,120) == WHITE and pixel(im,35,120) == RED

    click(page,95,120)
    page.locator('[data-act=maskEdit]').click()
    old = page.evaluate('maskDraft.nodes[0].u')
    move(page,51,72); page.mouse.down(); move(page,62,78); page.mouse.up()
    assert page.evaluate('maskDraft.nodes[0].u') != old
    page.locator('#maskHide').click()
    with page.expect_download() as d:
        page.locator('#btnSaveProj').click()
    saved = json.loads(Path(d.value.path()).read_text(encoding='utf-8'))
    assert saved['rows'][0]['cells'][0]['mask']['nodes'][0]['u'] != old
    assert saved['images'][0]['url'] == legacy['images'][0]['url']
    upload(page, saved)
    assert pixel(export(page),90,120) == WHITE

    page.set_viewport_size({'width':480,'height':820})
    page.locator('#btnFit').click()
    page.locator('#btnToolPen').click()
    expect(page.locator('#maskBar')).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth && document.querySelector('#stage').clientHeight > 160")
    assert not errors, errors
    browser.close()
    print('PASS: legacy and saved projects, lasso keep, curved pen hide, anchor edit, undo/redo, PNG pixels and DPI, narrow viewport')
