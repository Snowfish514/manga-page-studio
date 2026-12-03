from pathlib import Path
from io import BytesIO
import base64
import json
from PIL import Image
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent
RED = (220, 22, 33)
BLUE = (36, 81, 200)
WHITE = (255, 255, 255)

def asset(id, color):
    buf = BytesIO()
    Image.new('RGB', (400, 400), color).save(buf, format='PNG')
    return dict(id=id, name=id+'.png', w=400, h=400, url='data:image/png;base64,'+base64.b64encode(buf.getvalue()).decode())

def box(x,y,w,h):
    return [dict(x=x,y=y),dict(x=x+w,y=y),dict(x=x+w,y=y+h),dict(x=x,y=y+h)]

def upload(page, project):
    page.locator('#fileProj').set_input_files(dict(name='page.json',mimeType='application/json',buffer=json.dumps(project).encode()))
    page.wait_for_function("imgCache.get('red')?.naturalWidth === 400 && imgCache.get('blue')?.naturalWidth === 400")

def position(page, x, y):
    return page.evaluate('([x,y])=>{const r=canvas.getBoundingClientRect();return [r.left+view.ox+x*view.zoom,r.top+view.oy+y*view.zoom]}',[x,y])

def click(page,x,y):
    page.mouse.click(*position(page,x,y))

def move(page,x,y):
    page.mouse.move(*position(page,x,y),steps=6)

def drag(page,a,b):
    move(page,*a);page.mouse.down();move(page,*b);page.mouse.up()

def export(page):
    with page.expect_download() as d:
        page.locator('#btnExport2').click()
    with Image.open(d.value.path()) as im:
        assert im.size == (2150,3035) and abs(im.info['dpi'][0]-300)<.1
        return im.convert('RGB')

def pixel(im,x,y):
    return im.getpixel((round(x*300/25.4),round(y*300/25.4)))

with sync_playwright() as p:
    browser=p.chromium.launch(channel='msedge',headless=True)
    page=browser.new_page(viewport={'width':1440,'height':960})
    errors=[]
    page.on('pageerror', lambda err:errors.append(str(err)))
    page.goto((ROOT/'index.html').as_uri())
    expect(page.locator('.preset-grid button')).to_have_count(6)
    legacy=dict(rows=[dict(h=1,cells=[dict(w=1,imgId='red'),dict(w=1,imgId='blue')])], images=[asset('red',RED),asset('blue',BLUE)])
    upload(page,legacy)
    page.locator('[data-act=convertFrames]').click()
    assert page.evaluate("S.freeFrames.length===2 && S.freeFrames[0].imgId==='red'")
    click(page,40,60)
    drag(page,(12,12),(32,36))
    assert page.evaluate('S.freeFrames[0].points[0].x > 30')
    assert pixel(export(page),16,16)==WHITE
    page.keyboard.down('Alt');page.keyboard.down('Shift');drag(page,(45,58),(72,80));page.keyboard.up('Shift');page.keyboard.up('Alt')
    assert page.evaluate('computePanels().length===3 && Math.abs(computePanels().at(-1).w-computePanels().at(-1).h)<.001')
    page.locator('#btnToolPoly').click()
    for xy in [(104,153),(149,156),(126,199)]:click(page,*xy)
    page.keyboard.press('Enter')
    assert page.evaluate('S.freeFrames.length===4 && S.freeFrames.at(-1).points.length===3')
    page.locator('[data-tab=layout]').click()
    page.locator('[data-v=diagonal]').click()
    assert page.evaluate('S.freeFrames.length===2 && S.freeFrames[0].points[2].y!==S.freeFrames[0].points[3].y')

    project={**legacy,'freeFrames':[dict(points=box(28,45,92,85),imgId='red'),dict(points=box(60,140,95,80),imgId='blue')]}
    upload(page,project)
    before=export(page)
    assert pixel(before,105,123)==RED and pixel(before,132,123)==WHITE
    page.locator('#btnToolLasso').click()
    move(page,90,100);page.mouse.down()
    for xy in [(118,100),(118,126),(90,126),(90,100)]:move(page,*xy)
    page.mouse.up()
    page.locator('#maskLift').click()
    assert page.evaluate("S.foregrounds.length===1 && S.foregrounds[0].mask.mode==='keep' && !S.freeFrames[0].mask")
    drag(page,(105,110),(136,147))
    result=export(page)
    assert pixel(result,136,147)==RED and pixel(result,150,150)==BLUE
    assert pixel(before,130,140)==(17,17,17) and pixel(result,130,140)==RED, 'foreground covers lower panel border'
    with page.expect_download() as d:
        page.locator('#btnSaveProj').click()
    saved=json.loads(Path(d.value.path()).read_text(encoding='utf-8'))
    upload(page,saved)
    assert pixel(export(page),136,147)==RED
    assert not errors, errors
    browser.close()
    print('PASS: legacy conversion, corner edit, square, polygon, diagonal preset, lasso lift, layer movement, PNG pixels and project reload')
