const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {JSDOM}=require('../scripts/i18n-env.cjs');
const render=require('../extension/dil-render.js');

test('the isolated capture promptly sends an SVG decoding error to the parent',async()=>{
  const html=render.appBlockCaptureHtml({title:'sample',content:'<p>chart</p>'},'test');
  const code=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const doc=new JSDOM('<body><p>chart</p></body>'),w=doc.window;
  try{
    let onLoad;
    const posted=[];
    class DecodeErrorImage {set src(_url){this.onerror();}}
    vm.runInNewContext(code,{
      HTMLCanvasElement:class{getContext(){}},
      document:w.document,XMLSerializer:w.XMLSerializer,getComputedStyle:w.getComputedStyle.bind(w),
      Image:DecodeErrorImage,parent:{postMessage:data=>posted.push(data)},
      addEventListener:(type,fn)=>{if(type==='load')onLoad=fn;},
      setTimeout:(fn,delay)=>delay===300?0:fn(),clearTimeout:()=>{},requestAnimationFrame:fn=>fn()
    });
    await onLoad();
    assert.equal(posted.length,1);
    assert.equal(posted[0].nonce,'test');
    assert.equal(posted[0].error,'appblock-preview-svg');
  }finally{w.close();}
});

test('the parent localizes the SVG error and removes the preview frame',async()=>{
  const dom=new JSDOM('<body/>'),w=dom.window;
  try{
    const result=render.appBlockPreview({title:'sample',content:'<p>chart</p>'},w.document,{timeout:1000});
    const frame=w.document.querySelector('iframe');
    const nonce=frame.srcdoc.match(/\)\("(ab-[a-z0-9]+)",/)[1];
    w.dispatchEvent(new w.MessageEvent('message',{source:frame.contentWindow,data:{nonce,error:'appblock-preview-svg'}}));
    await assert.rejects(result,/预览 SVG 无法加载/);
    assert.equal(w.document.querySelector('iframe'),null);
  }finally{w.close();}
});
