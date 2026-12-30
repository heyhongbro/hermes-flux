import { verifySettings } from './flux-settings.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const dir = path.resolve('artifacts/gallery');
const base = path.resolve('packages/ui/src');
await mkdir(dir, {recursive:true});
const {outputFiles} = await build({
  entryPoints: ['scripts/preview/flux-gallery.jsx'], bundle:true, write:false,
  platform:'browser', target:'es2022', jsx:'automatic', minify:true, legalComments:'inline',
  define:{'process.env.NODE_ENV':'"production"'},
});
const cli = ['packages/ui',''].map(root => path.resolve(root,'node_modules/@tailwindcss/cli/dist/index.mjs')).find(existsSync);
assert.ok(cli,'Tailwind CLI missing');
const css = execFileSync(process.execPath,[cli,'-i',path.join(base,'tailwind-entry.css'),'--minify'],{encoding:'utf8',maxBuffer:16*1024*1024});
const lab = await readFile('scripts/preview/flux-gallery.css','utf8');
const logo = (await readFile(path.join(base,'icons/brand/hermes-flux-mark.svg'))).toString('base64');
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Flux Design System 2.0</title><style>'+css+lab.replace('BRAND',logo)+'</style><body><div id="root"></div><script>'+outputFiles[0].text.replace(/<\/script/gi,'<\\/script')+'</script></body></html>';
const file = path.join(dir,'Flux-DS2-Gallery.html');
await writeFile(file,html);
const browser = await chromium.launch();
try {
  for (const width of [1360,390,320]) {
    const touch = width < 600;
    const p = await browser.newPage({viewport:{width,height:960},offline:true,hasTouch:touch, isMobile:touch});
    const errors=[];
    p.on('pageerror', e=>errors.push(e.message));
    p.setDefaultTimeout(4000);
    const id = key=>p.getByTestId(key);
    const hit = loc=>touch ? loc.tap() : loc.click();
    const capture = async (name, fullPage = true)=>{
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,name);
      await p.screenshot({path:path.join(dir,name+'-'+width+'.png'),fullPage,animations:'disabled'});
    };
    await p.context().tracing.start({screenshots:true,snapshots:true});
    try {
      await p.goto(pathToFileURL(file).href);
      await id('gateway-demo').waitFor();
      await capture('gateways');
      const resources = id('aggregate').getByRole('button');
      assert.equal(await resources.count(),3);
      await hit(resources.nth(1));
      assert.equal(await id('resource-key').textContent(),'work / hermes');
      await hit(resources.first());
      assert.equal(await id('resource-key').textContent(),'lab / hermes');
      const segment = p.locator('[data-segmented-value="work"]');
      if (touch) {
        await segment.scrollIntoViewIfNeeded();
        const box = await segment.boundingBox();
        await p.touchscreen.tap(box.x + box.width/2, box.y - 3);
      } else await hit(segment);
      assert.equal(await id('pair-target').textContent(),'work');
      assert.equal(await id('menu-target').textContent(),'lab');
      const trigger = id('scope-menu');
      if(touch) assert.ok((await trigger.boundingBox()).height>=44);
      await hit(trigger);
      const menu = p.getByRole(touch?'dialog':'menu');
      await menu.waitFor();
      const option = menu.getByRole(touch?'button':'menuitemradio',{name:/Studio/}).first();
      if(touch) assert.ok((await option.boundingBox()).height>=44);
      assert.equal(await menu.evaluate(el=>getComputedStyle(el).getPropertyValue('--card').trim()),'#191a1e');
      assert.equal(await menu.evaluate(el=>getComputedStyle(el).backgroundColor), touch ? 'rgb(15, 16, 18)' : 'rgb(37, 38, 44)');
      if (touch) {
        const card = menu.locator('[data-sheet-card="true"]').first();
        assert.equal(await card.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(25, 26, 30)');
      }
      await capture('picker', false);
      await hit(option);
      await menu.waitFor({state:'hidden'});
      assert.equal(await id('menu-target').count(),0);
      await hit(trigger);
      await hit(menu.getByRole(touch?'button':'menuitemradio',{name:/Work/}).first());
      assert.equal(await id('menu-target').textContent(),'work');
      await hit(id('stale'));
      assert.equal(await id('menu-target').count(),0);
      await hit(trigger);
      await hit(menu.getByRole(touch?'button':'menuitemradio',{name:/Lab/}).first());
      assert.equal(await id('menu-target').textContent(),'lab');
      await hit(id('trace-tab'));
      await capture('trace');
      const group = p.locator('[data-trace-group="true"] > summary');
      await hit(group);
      const failure = p.locator('[data-call="check"] summary');
      await hit(failure);
      assert.ok(await p.getByText('TS2322 · Type mismatch in preview fixture',{exact:true}).isVisible());
      await capture('tools');
      if (touch) {
        const label = failure.locator('.flux-step__label');
        assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth), 'tool action truncated');
      }
      const thought = p.locator('[data-kind="thought"] > summary').first();
      if(touch) await thought.tap(); else {await thought.focus(); await p.keyboard.press('Enter');}
      const open = () => p.locator('details[open][data-kind="thought"]').count();
      assert.equal(await open(),1);
      await hit(id('theme'));
      assert.equal(await open(),1);
      await capture('light');
      await hit(id('first-step'));
      const first = p.locator('[data-call="read"] details');
      await hit(first.locator('summary'));
      await hit(id('append'));
      assert.ok(await first.evaluate(el=>el.open));
      await hit(id('reorder'));
      assert.ok(await first.evaluate(el=>el.open));
      await hit(id('new-turn'));
      assert.equal(await open(),0);
      assert.equal(await first.evaluate(el=>el.open),false);
      for (const axis of ['source','session','step']) {
        await hit(thought);
        assert.equal(await open(),1);
        await hit(id('new-'+axis));
        assert.equal(await open(),0);
      }
      await hit(id('kit-tab'));
      await p.getByRole('switch').first().waitFor();
      const variants = id('button-variants').getByRole('button');
      assert.deepEqual(await variants.evaluateAll(nodes => nodes.map(el => el.dataset.variant)),
        ['default', 'outline', 'secondary', 'ghost', 'link', 'destructive', 'ghost-destructive', 'outline']);
      assert.ok(await variants.last().isDisabled());
      for (const button of await variants.all()) {
        const box = await button.boundingBox();
        assert.equal(box.height, 32);
        if (touch) {
          assert.ok(box.width >= 44);
          if (await button.isEnabled()) {
            await button.scrollIntoViewIfNeeded();
            assert.ok(await button.evaluate(el => {
              const r = el.getBoundingClientRect();
              return [r.top - 5, r.bottom + 5].every(y => el.contains(document.elementFromPoint(r.x + r.width / 2, y)));
            }), 'Mobile button must own the full touch area');
          }
        }
      }
      await capture('kit');
      const filter = p.getByRole('textbox',{name:'搜索智能体'});
      await filter.fill('missing-bot');
      await p.getByText('未找到智能体',{exact:true}).waitFor();
      await hit(p.getByRole('button',{name:'清空搜索'}));
      assert.equal(await filter.inputValue(),'');
      const toggle = p.getByRole('switch').first();
      await hit(toggle);
      assert.equal(await toggle.getAttribute('aria-checked'),'false');
      await hit(id('gateway-tab'));
      await hit(trigger);
      await menu.waitFor();
      assert.equal(await menu.evaluate(el=>getComputedStyle(el).getPropertyValue('--card').trim()),'#ffffff');
      assert.equal(await menu.evaluate(el=>getComputedStyle(el).backgroundColor), touch ? 'rgb(242, 243, 245)' : 'rgb(255, 255, 255)');
      if (touch) {
        const card = menu.locator('[data-sheet-card="true"]').first();
        assert.equal(await card.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
      }
      await p.keyboard.press('Escape');
      await menu.waitFor({state:'hidden'});
      assert.deepEqual(errors,[]);
      console.log('PASS Flux Gallery',width);
    } catch (error) {
      await p.screenshot({path:path.join(dir,'failure-'+width+'.png')});
      await p.context().tracing.stop({path:path.join(dir,'trace-'+width+'.zip')});
      console.error(errors);
      throw error;
    } finally { await p.context().close(); }
  }
  await verifySettings(browser, dir, css);
} finally {await browser.close();}
