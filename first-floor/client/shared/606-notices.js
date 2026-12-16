(() => {
  'use strict';
  if (window.notice606) return;
  const theme=document.createElement('style');
  theme.id='theme-notice-606';
  theme.textContent=[
    '#notice-606,#bjl-result{position:fixed;left:50%;transform:translateX(-50%);bottom:17%;bottom:max(17%,calc(12px + env(safe-area-inset-bottom)));box-sizing:border-box;z-index:2147483646;width:max-content;max-width:min(90vw,440px);font:500 15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif!important;text-align:center;color:#ffe8bc!important;border-radius:15px!important;border:1px solid #b38a4f;background:linear-gradient(150deg,#402918fa,#1a120efc)!important;box-shadow:inset 0 1px #fff2,0 9px 28px #17090366;padding:11px 19px!important;white-space:pre-line;overflow-wrap:anywhere;user-select:none}',
    '#notice-606{pointer-events:none}',
    '#bjl-result button{appearance:none;background:linear-gradient(#ffedbd,#e7b465);color:#39200a;border:1px solid #ffdc97;border-radius:10px;min-height:42px;padding:0 17px;font:600 15px system-ui;cursor:pointer;touch-action:manipulation}',
    '#bjl-result button:active{filter:brightness(.9)}',
    '@media(prefers-reduced-motion:no-preference){#notice-606{animation:fade606 .14s ease-out}@keyframes fade606{from{opacity:.15}to{opacity:1}}}'
  ].join('\n');
  (document.head||document.documentElement).append(theme);
  let last=0;
  function notice(txt){
    if(!document.body || typeof txt!=='string' || !txt.trim())return false;
    let n=document.getElementById('notice-606');
    if(document.getElementById('bjl-result'))return false;
    txt=txt.trim();
    if(n && n.textContent===txt && Date.now()-last<1700)return true;
    n?.remove();n=document.createElement('div');n.id='notice-606';
    n.setAttribute('role','status');n.setAttribute('aria-live','polite');
    n.textContent=txt;document.body.append(n);last=Date.now();
    setTimeout(()=>n.remove(),Math.min(5200,Math.max(2050,txt.length*105)));
    return true;
  }
  window.notice606=notice;
  const child=(n,k)=>n?.getChildByName(k),tf=n=>n?.getComponent('cc.UITransform');
  function mute(n,type){
    const c=n?.getComponent('cc.'+type);
    if(c)c.enabled=false;
  }
  function box(n,x,y,w,h){
    mute(n,'Widget');tf(n).setAnchorPoint(.5,.5);tf(n).setContentSize(w,h);n.setPosition(x,y,0);
  }
  function text(n,x,y,w,h,size,ink,bold=true){
    const a=n.getComponent('cc.Label');
    a.overflow=cc.Label.Overflow.SHRINK;a.enableWrapText=!bold;
    a.horizontalAlign=cc.Label.HorizontalAlign.CENTER;
    a.verticalAlign=cc.Label.VerticalAlign.CENTER;
    a.fontSize=size;a.lineHeight=Math.round(size*1.44);
    a.color=new cc.Color(ink);a.enableOutline=false;a.isBold=bold;
    box(n,x,y,w,h);
  }
  const palette=new Map();
  function paint(n,w,h,r,top,bottom,stroke){
    let a=child(n,'606-surface');
    if(!a){
      a=new cc.Node('606-surface');a.layer=n.layer;n.addChild(a);
      a.setSiblingIndex(0);a.addComponent(cc.Sprite).sizeMode=cc.Sprite.SizeMode.CUSTOM;
    }
    const id=[w,h,r,top].join('/');
    let frame=palette.get(id);
    if(!frame){
      const c=document.createElement('canvas');c.width=w;c.height=h;
      const g=c.getContext('2d');
      const shade=g.createLinearGradient(0,0,0,h);
      shade.addColorStop(0,top);shade.addColorStop(1,bottom);
      const k=4;
      g.beginPath();g.moveTo(r+k,k);g.arcTo(w-k,k,w-k,h-k,r);g.arcTo(w-k,h-k,k,h-k,r);
      g.arcTo(k,h-k,k,k,r);g.arcTo(k,k,w-k,k,r);g.closePath();
      g.fillStyle=shade;g.fill();g.strokeStyle=stroke;g.lineWidth=4;g.stroke();
      if(w===962){
        for(const side of [-1,1]){
          const x=w/2+side*182;
          const brush=g.createLinearGradient(x,0,x+side*165,0);
          brush.addColorStop(0,'#efc37b');brush.addColorStop(1,'rgba(239,195,123,0)');
          g.fillStyle=brush;g.fillRect(x,92,side*165,4);
          g.save();g.translate(x,94);g.rotate(Math.PI/4);g.fillRect(-7,-7,14,14);g.restore();
        }
      }
      frame=cc.SpriteFrame.createWithImage(c);frame.addRef();palette.set(id,frame);
      if(palette.size>12){const first=palette.keys().next().value;palette.get(first).decRef();palette.delete(first);}
    }
    a.getComponent(cc.Sprite).spriteFrame=frame;tf(a).setContentSize(w,h);
    mute(n,'Sprite');
  }
  function skin(view){
    const n=view.node,body=child(n,'window_bg'),row=child(body,'Layout');
    const ok=child(row,'btn_ok'),cancel=child(row,'btn_cancel'),mask=child(n,'mask');
    const title=view.lab_title?.node,content=view.lab_content?.node,yes=view.lab_ok?.node,no=view.lab_cancel?.node;
    if(![body,row,ok,cancel,mask,title,content,yes,no].every(v=>tf(v)))return;
    if(![title,content,yes,no].every(v=>v.getComponent('cc.Label')))return;
    const s=cc.view.getVisibleSize(),two=!!cancel.active;
    const ln=content.getComponent('cc.Label').string || view.config?.content || '';
    const lines=String(ln).split('\n').reduce((s,l)=>s+Math.max(1,Math.ceil(l.length/17)),0);
    const w=962,h=552+Math.min(670,Math.max(0,lines-2)*61);
    const scale=Math.min(s.width/1060,s.height/(h+120),1.1);
    box(mask,0,0,s.width+40,s.height+40);
    const m=mask.getComponent('cc.Sprite');
    if(m)m.color=new cc.Color(14,8,5,167);
    mute(n,'Sprite');
    const line=child(body,'line');if(line)line.active=false;
    box(body,0,0,w,h);body.setScale(scale,scale,1);
    paint(body,w,h,54,'#402918','#1a120e','#c99a56');
    text(title,0,h/2-94,340,98,58,'#ffe7b4');
    text(content,0,27,844,h-345,46,'#fff1d7',false);
    mute(row,'Layout');box(row,0,-h/2+124,854,154);
    // Keep the application's original buttons, identifiers and event handlers.
    ok.setScale(1,1,1);cancel.setScale(1,1,1);
    box(ok,two?220:0,0,two?414:840,150);
    paint(ok,two?414:840,150,31,'#f6d99a','#efc681','#ffdfa3');
    text(yes,0,0,two?378:784,126,48,'#381e09');
    if(two){
      box(cancel,-220,0,414,150);
      paint(cancel,414,150,31,'#493322','#402c1d','#aa7f48');
      text(no,0,0,378,126,48,'#ffe2af');
    }
  }
  let ready=false,tries=0;
  const decorated=new WeakSet();
  function watch(){
    const get=k=>window.System?.get?.('chunks:///_virtual/'+k+'.ts')?.[k]?.prototype;
    const win=get('CommonPrompt'),info=get('Notify');
    if(win?.onAdded && !decorated.has(win)){
      const orig=win.onAdded;
      win.onAdded=function(...args){
        const out=orig.apply(this,args);
        if(this.node?.scene?.name==='lobby'){
          try{skin(this);}catch(e){console.warn('[606] 提示框沿用原布局',e);}
        }
        return out;
      };
      decorated.add(win);
    }
    if(info?.toast && !decorated.has(info)){
      const orig=info.toast;
      info.toast=function(t,localized){
        const out=orig.apply(this,arguments);
        if(!localized && this.node?.scene?.name==='lobby' && typeof t==='string' && notice(t)){
          // Keep the original animation lifetime, interval bookkeeping and disposal.
          const a=this.node.getComponent('cc.UIOpacity')||this.node.addComponent('cc.UIOpacity');
          a.opacity=0;
          mute(this.node,'Sprite');mute(this.lab_content?.node,'Label');
        }
        return out;
      };
      decorated.add(info);
    }
    ready=!!win && !!info && decorated.has(win) && decorated.has(info);
    if(!ready && ++tries<360)setTimeout(watch,250);
  }
  watch();
})();