const fs = require('node:fs'), path = require('node:path');
const JSZip = require('../extension/jszip.min.js');
const render = require('../extension/dil-render.js');
const source = path.join(__dirname, '..', 'obsidian-plugin');
const output = path.join(__dirname, '..', 'releases');
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
const dir = path.join(output, manifest.id);
function bundle() {
  const papers = fs.readFileSync(path.join(source, 'papers.cjs'), 'utf8');
  return fs.readFileSync(path.join(source, 'main.cjs'), 'utf8')
    .replace("require('./papers.cjs')", () => '((require) => {const module = {exports:{}};\n'+papers+'\nreturn module.exports;})(require)')
    .replace("'__CHAT_UI_RUNTIME__'", () => JSON.stringify(render.source()));
}
async function build() {
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, 'main.js'), bundle());
  for (const file of ['manifest.json', 'styles.css']) fs.copyFileSync(path.join(source, file), path.join(dir, file));
  const zip = new JSZip();
  for (const file of ['main.js', 'manifest.json', 'styles.css']) zip.file(`${manifest.id}/${file}`, fs.readFileSync(path.join(dir, file)));
  const archive = path.join(output, `${manifest.id}-obsidian-${manifest.version}.zip`);
  fs.writeFileSync(archive, await zip.generateAsync({type:'nodebuffer', compression:'DEFLATE'}));
  console.log(archive);
}
if (require.main === module) build().catch(err => {console.error(err);process.exitCode = 1;});
module.exports = {bundle};
