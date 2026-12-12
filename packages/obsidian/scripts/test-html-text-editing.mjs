import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function testHtmlTextEditing({ page, poll, workspace, shelfPath, shelf }) {
  const original = '<!doctype html><meta charset="utf-8"><style>h2{color:teal}</style><h2>Same</h2><h2>Same</h2><p id="generated"></p><p role="status">Waiting for the chart</p><p>Keep <b>bold</b></p><script>document.querySelector("#generated").textContent = "Generated"</script>';
  const source = path.join(workspace, 'copy-edit.html');
  const route = 'examples/copy-edit.html';
  await writeFile(source, original);
  await writeFile(shelfPath, JSON.stringify({ ...shelf, artifacts: [...shelf.artifacts, { project: 'Reports', source, route, title: 'Copy edit test' }] }));
  await poll(() => page.evaluate(route => app.plugins.getPlugin('docshelf').catalog.artifacts.some(artifact => artifact.route === route), route), 'Copy edit fixture was not registered.');
  const open = () => page.evaluate(async route => {
    const plugin = app.plugins.getPlugin('docshelf');
    const leaf = app.workspace.getMostRecentLeaf();
    await plugin.openArtifact(plugin.catalog.artifacts.find(artifact => artifact.route === route), null, '', leaf);
    return leaf.id;
  }, route);
  const leafId = await open();
  const edit = page.getByLabel('Edit text', { exact: true }).locator('visible=true');
  const toolbar = page.locator('.docshelf-html-edit-toolbar:visible');
  const preview = page.frameLocator('iframe[title="Static report text editor"]');
  const save = toolbar.getByRole('button', { name: 'Save', exact: true });
  const field = preview.getByRole('textbox', { name: 'Edit wording' });
  const start = async () => {
    await edit.click();
    await preview.locator('h2').nth(1).waitFor();
  };
  await start();
  assert.equal(await preview.locator('[data-docshelf-edit-text]').count(), 2);
  assert.equal(await preview.locator('#generated').textContent(), '');
  assert.equal(await preview.locator('h2').last().evaluate(el => getComputedStyle(el).color), 'rgb(0, 128, 128)');
  await preview.locator('h2').last().press('Enter');
  await field.fill('한글 & 🙂');
  await field.dispatchEvent('compositionstart');
  assert.equal(await save.isDisabled(), true);
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal(await readFile(source, 'utf8'), original);
  await field.dispatchEvent('compositionend');
  await save.click();
  const expected = original.replace('<h2>Same</h2><h2>Same</h2>', '<h2>Same</h2><h2>한글 &amp; 🙂</h2>');
  assert.equal(await readFile(source, 'utf8'), expected);
  await edit.waitFor();
  assert.equal(await page.evaluate(() => app.workspace.getMostRecentLeaf().id), leafId);
  assert.equal(await page.locator('webview.docshelf-webview:visible').count(), 1);
  await start();
  await preview.locator('h2').last().click();
  await field.fill('Discard this');
  await toolbar.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await readFile(source, 'utf8'), expected);
  await start();
  await preview.locator('h2').last().click();
  await field.fill('Keep my draft');
  const changed = expected.replace('<h2>Same</h2>', '<h2>External change</h2>');
  await writeFile(source, changed);
  await save.click();
  await toolbar.getByText(/changed outside/).waitFor();
  assert.equal(await readFile(source, 'utf8'), changed);
  // Navigate the same leaf away; no details from one report may be written into another.
  await page.evaluate(async () => {
    const plugin = app.plugins.getPlugin('docshelf');
    await plugin.openArtifact(plugin.catalog.artifacts[0], null, '', app.workspace.getMostRecentLeaf());
  });
  await open();
  await edit.click();
  assert.equal(await page.getByRole('textbox', { name: 'Recovered wording' }).inputValue(), 'Keep my draft');
  assert.equal(await save.isDisabled(), true);
  await toolbar.getByRole('button', { name: 'Discard draft' }).click();
  assert.equal(await readFile(source, 'utf8'), changed);
  await writeFile(shelfPath, JSON.stringify(shelf));
  console.log('Native HTML text editing: static appearance, keyboard entry, composition, exact Save, Cancel, conflict and recovery passed.');
}
