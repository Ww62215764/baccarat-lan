
(() => {
  'use strict';
  const origin='https://h5.example.invalid';
  if(location.origin!=="https://backup.example.invalid")return;
  const base=origin+':18777/bjl-company/';
  // A marker is a hint for a read-only check. It never authorizes a release.
  // Older launchers auto-released shared markers, so don't write their key.
  const saved=()=> 'bjl.hall.last.'+member();
  const previousKey=()=> 'bjl.overseas.order.'+member();
  const remembered=()=>localStorage.getItem(saved())||localStorage.getItem(previousKey());
  function forget(ref){
    for(const key of [saved(),previousKey()]){
      if(localStorage.getItem(key)===ref)localStorage.removeItem(key);
    }
  }
  const eligible=()=>/^[1-9][0-9]{0,9}$/.test(member()||'') && Boolean(localStorage.getItem('Token'));
  let music;
  const member=()=>localStorage.getItem('UserID');
  let busy=false, panel, timer, userModule;
  const player=()=>userModule ||= window.System.import('chunks:///_virtual/User.ts');
  function checkSignal(signal){
    if(signal?.aborted)throw new DOMException('已取消过期请求','AbortError');
  }
  // A caller may stop waiting for shared renewal without interrupting other views.
  function waitForRenewal(promise,signal){
    if(!signal)return promise;
    checkSignal(signal);
    return new Promise((resolve,reject)=>{
      const abort=()=>reject(new DOMException('已取消过期请求','AbortError'));
      signal.addEventListener('abort',abort,{once:true});
      promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
    });
  }
  async function api(action,body={},signal){
    checkSignal(signal);
    // Preserve chip order and the draft revision while keeping the largest
    // legal draft inside the existing 12,288-byte envelope.
    if(action==='view'&&body.screen==='draft'&&Array.isArray(body.chips)&&body.chips.length>400){
      const {chips,...fields}=body;
      body={...fields,compactChips:chips.map(({key,value})=>[key,value])};
    }
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),action==='view'&&body.screen==='hall'?6000:16000);
    const abort=()=>controller.abort();
    signal?.addEventListener('abort',abort,{once:true});
    try{
      const response=await fetch(base+"formal",{method:'POST',credentials:'omit',cache:'no-store',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify(action==='view'?{version:2,action,...body}:{version:2,action,...body,member:member(),token:localStorage.getItem('Token')})});
      if(response.status===403){const e=Error('登录状态已变化，请重新进入');e.status=403;throw e;}
      if(response.status===409){const error=await response.json();const err=Error(error.error||'本局状态已更新，请重试');err.status=409;throw err;}
      if(!response.ok){
        const error=Error(response.status===503?'服务暂时繁忙，请稍后重试':'未取得公司回执，请重试');
        error.status=response.status;
        throw error;
      }
      return await response.json();
    }finally{clearTimeout(timeout);signal?.removeEventListener('abort',abort);}
  }
  async function balance(scene,row){
    const u=(await player()).User.single;
    if(row.member!==member()||String(u.m_dwUserID)!==row.member||u.m_userToken!==localStorage.getItem('Token'))throw Error('会员已切换');
    if(!Number.isSafeInteger(row.balance)||row.balance<0)throw Error('公司余额回执无效');
    u.m_lUserScore=row.balance/100;
    scene.updateUserInfo();
    window.EventManager?.emit?.('refresh-gold');
  }
  function notice(text,action,label='重试'){
    document.getElementById('bjl-result')?.remove();
    const el=document.createElement('div');el.id='bjl-result';
    el.style.cssText='position:fixed;bottom:15%;left:50%;transform:translateX(-50%);background:#19232d;color:white;border-radius:10px;padding:10px 16px;z-index:2147483646;font:15px system-ui;box-sizing:border-box;width:max-content;max-width:92vw;text-align:center';
    el.append(text);
    if(action){const button=document.createElement('button');button.textContent=label;button.onclick=action;button.style.marginLeft='10px';el.append(button);}
    document.body.append(el);if(!action)setTimeout(()=>el.remove(),4000);
  }
  function dismiss(){
    clearTimeout(timer);panel?.remove();panel=null;delete window.bjlObserved;
    document.getElementById('bjl-result')?.remove();
  }
  function returnToFloor(){
    dismiss();
    if(music){const resume=music;music=null;resume();}
  }
  async function release(scene,ref,owner){
    if(busy||!eligible()||owner!==member()||!ref)return;
    const source=panel;
    const retry=()=>{
      if(panel===source&&member()===owner&&remembered()===ref)return release(scene,ref,owner);
    };
    clearTimeout(timer);
    const started=performance.now();
    const wasInGame=Boolean(panel);
    busy=true;
    try{
      const r=await api('release',{ref});
      const receiptAt=performance.now();
      if(r.active===ref)throw Error('等待公司结算');
      await balance(scene,r);
      const balanceAt=performance.now();
      forget(ref);
      returnToFloor();
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        sessionStorage.setItem('bjl.lastReturnTiming',JSON.stringify({ref,wasInGame,
          elapsedMs:Math.round(performance.now()-started),requestMs:Math.round(receiptAt-started),
          updateMs:Math.round(balanceAt-receiptAt),paintWaitMs:Math.round(performance.now()-balanceAt),
          visibility:document.visibilityState,balanceMinor:r.balance}));
      }));
      document.getElementById('bjl-result')?.remove();
    }catch(e){
      if(member()!==owner||panel!==source)return;
      if(e.message==='等待原局开奖结果'){
        notice('本局尚未开奖，开奖后自动返回一楼');
        timer=setTimeout(retry,3000);
      }else{
        notice(e.message,retry);
      }
    }
    finally{busy=false;}
  }
  // pc606-visit-v1: the real table can be viewed even with no whole points.
  const visitor=row=>row?.visitOnly===true && (row.active===''||row.active===null) && row.held===0 &&
    Number.isSafeInteger(row.balance) && row.balance>=0 && row.balance<100 &&
    row.available===row.balance && typeof row.viewer==='string' && row.viewer.length>=24;
  async function visit(scene,row,owner,login){
    if(!visitor(row))throw Error('桌况暂时无法读取，请稍后重试');
    const current=()=>!panel && owner===member() && row.member===owner && eligible() &&
      login===localStorage.getItem('Token') && scene.isValid!==false &&
      scene.node?.activeInHierarchy!==false && (scene.androidCurrentFloor?.()??scene._lobbyFloor??1)===1;
    if(!current())return;
    await balance(scene,row);
    const audio=(await window.System.import('chunks:///_virtual/cgps.ts')).cgps.audio;
    if(!current())return;
    music=audio.muteMusicTemporarily();
    display(scene,row);
  }
  function display(scene,row){
    dismiss();
    
    const frame=document.createElement('iframe');
    frame.id='bjl-view';frame.title='百家乐大厅';panel=frame;
    frame.style.cssText='position:fixed;inset:0;width:100%;height:100%;background:#132125;border:0;z-index:2147483645';
    const limits=new Map();
    const watch=visitor(row),loginAtEntry=localStorage.getItem('Token');
    const walletScope=watch?'':'bjl2.'+row.member+'.'+row.active;
    let renewal,terminal;
    let deskBalance=(row.available??row.held)/100;
    function stop(code){
      if(!terminal){
        const message=code==='HALL_AUTH'?'登录已失效':'本场已结束';
        terminal=Object.assign(Error(message),{code});
        clearTimeout(timer);
        // Desk pages also use this bridge. Don't leave a disconnected desk trapped.
        if(panel===frame&&!frame.contentDocument?.getElementById('hall-status')){
          notice(message,leave,'返回一楼');
        }
      }
      return terminal;
    }
    function leave(){
      if(panel!==frame||busy)return;
      if(row.member!==member()||!eligible())stop('HALL_AUTH');
      if(watch){
        returnToFloor();
        if(terminal?.code==='HALL_AUTH')notice('登录状态已变化，请重新登录');
        return;
      }
      if(!terminal)return release(scene,row.active,row.member);
      returnToFloor();
      if(row.member!==member()||!eligible()||terminal.code==='HALL_AUTH'){
        notice('登录状态已变化，请重新登录');return;
      }
      // A sealed receipt does not prove the company acknowledged the credit.
      return restore(scene,row.active);
    }
    function check(child){
      if(panel!==frame||child!==frame.contentWindow)throw Error('会话已关闭');
      if(row.member!==member()||!eligible())throw stop('HALL_AUTH');
      if(watch&&localStorage.getItem('Token')!==loginAtEntry)throw stop('HALL_AUTH');
      if(terminal)throw terminal;
    }
    window.bjlObserved={
      account(child){check(child);return {name:'会员 '+row.member,balance:deskBalance};},
      limits(child,n){check(child);return limits.get(n);},
      async read(child,params,signal){
        const sourceDocument=frame.contentDocument;
        const verify=()=>{
          checkSignal(signal);
          check(child);
          if(frame.contentDocument!==sourceDocument)throw new DOMException('页面已切换','AbortError');
        };
        verify();
        if(watch){
          if(params.screen==='hall')params={screen:'hall',versions:params.versions};
          else if(params.screen==='desk')params={screen:'desk',number:params.number};
          else throw Error('当前没有可投注的整分');
        }
        let result;
        const key=row.viewer;
        try{
          try{result=await api('view',{...params,key},signal);}
          catch(e){
            if(e.status!==403)throw e;
            verify();
            if(row.viewer===key){
              renewal ||= api('state',watch?{visitIfEmpty:true}:{}).finally(()=>{renewal=null;});
              const fresh=await waitForRenewal(renewal,signal);
              verify();
              if(fresh.member!==row.member)throw stop('HALL_AUTH');
              if((watch?!visitor(fresh):fresh.active!==row.active)||!fresh.viewer)throw stop('HALL_ENDED');
              row.viewer=fresh.viewer;
              if(Number.isSafeInteger(fresh.available))deskBalance=fresh.available/100;
            }
            verify();
            result=await api('view',{...params,key:row.viewer},signal);
          }
        }catch(e){
          verify();
          if(e.status===403)throw stop('HALL_AUTH');
          if(e.status===409&&e.message==='本场已结束')throw stop('HALL_ENDED');
          throw e;
        }
        verify();
        if(result.state){
          result.state.walletScope=walletScope;
          if(Number.isFinite(result.state.balance))deskBalance=result.state.balance;
        }
        if(params.screen==='hall'&&Array.isArray(result)&&result.length===108){
          const minor=result[0]?.availableMinor;
          if(Number.isSafeInteger(minor)&&minor>=0)deskBalance=minor/100;
          result.forEach((r,i)=>{
            if(Array.isArray(r?.limits)&&r.limits.length===2&&r.limits.every(Number.isFinite))limits.set(i+1,r.limits);
            else limits.delete(i+1);
          });
        }
        return result;
      },
      leave(child){if(child===frame.contentWindow)return leave();}
    };
    const assetRoot="/floor484/";
    frame.src=assetRoot+'hall-2f0be27ed2c501/hall.html';
    document.body.append(frame);
  }
  let restoring=null;
  async function enter(scene){
    if(restoring && !panel && restoring.scene===scene && restoring.owner===member() &&
        restoring.token===localStorage.getItem('Token') && eligible()){
      restoring.wantsReturn=true;
      return;
    }
    if(busy||panel||!eligible())return;
    busy=true;
    try{
      const owner=member(),login=localStorage.getItem('Token');
      const state=await api('state',{visitIfEmpty:true});let row=state;
      if(owner!==member()||login!==localStorage.getItem('Token'))throw Error('会员已切换');
      if(state.member!==member()||!eligible())throw Error('会员已切换');
      if(!row.active){
        // pc606-funds-v1: only a transferable whole point can create a hold.
        if(!Object.prototype.hasOwnProperty.call(state,'active') ||
           !Number.isSafeInteger(state.balance) || state.balance<0)throw Error('暂时无法核对余额，请重试');
        if(state.balance<100){
          await visit(scene,state,owner,login);
          return;
        }
        const ref='BA'+crypto.randomUUID().replaceAll('-','').slice(0,30);
        localStorage.setItem(saved(),ref);
        row=await api('open',{ref,previous:state.latest});
      }
      if(row.member!==member()||!eligible())throw Error('会员已切换');
      if(row.active&&!row.viewer){pending(scene,row);return;}
      if(!row.active)throw Error('暂时无法进入牌桌，请重试');
      localStorage.setItem(saved(),row.active);await balance(scene,row);
      const audio=(await window.System.import('chunks:///_virtual/cgps.ts')).cgps.audio;
      music=audio.muteMusicTemporarily();display(scene,row);
    }catch(e){notice(e.message,()=>restore(scene));}
    finally{busy=false;}
  }
  function pending(scene,row){
    // Only an explicit retry may deliver an already-sealed, unacknowledged receipt.
    const {active,member:owner}=row;
    localStorage.setItem(saved(),active);
    notice('上场回收待确认',()=>{
      if(!panel&&owner===member()&&remembered()===active)return release(scene,active,owner);
    },'重试回收');
  }
  async function restore(scene,expected=remembered()){
    if(busy||panel||!eligible())return;
    busy=true;
    const owner=member(),token=localStorage.getItem('Token');
    const job=restoring={owner,token,scene,wantsReturn:false};
    const current=()=>restoring===job && !panel && owner===member() && token===localStorage.getItem('Token') &&
      eligible() && scene.isValid!==false && scene.node?.activeInHierarchy!==false;
    try{
      const r=await api('state');
      if(!current()||r.member!==owner)return;
      await balance(scene,r);
      if(!current())return;
      if(r.active!==expected)forget(expected);
      if(!r.active){
        document.getElementById('bjl-result')?.remove();
        if(job.wantsReturn && Number.isSafeInteger(r.balance) && r.balance>=0 && r.balance<100){
          const fresh=await api('state',{visitIfEmpty:true});
          if(!current()||fresh.member!==owner)return;
          if(visitor(fresh)){await visit(scene,fresh,owner,token);return;}
          notice('场次信息已更新，请再点百家乐确认');return;
        }
        if(job.wantsReturn)notice('上场已结束，再点百家乐可进入新场');
        return;
      }
      // A stale local marker is never an instruction to seal a different order.
      if(!r.viewer){
        if(r.active===expected)pending(scene,r);
        else notice('百家乐上场待回收，请点百家乐核对');
        return;
      }
      const canResume=()=>current() && remembered()===r.active &&
        (scene.androidCurrentFloor?.()??scene._lobbyFloor??1)===1;
      if(job.wantsReturn && canResume()){
        const audio=(await window.System.import('chunks:///_virtual/cgps.ts')).cgps.audio;
        if(canResume()){
          music=audio.muteMusicTemporarily();
          display(scene,r);
          return;
        }
      }
      // A live playable order needs no interstitial on lobby startup.
      // A click during a different/changed session must still be confirmed.
      if(current() && job.wantsReturn)
        notice('场次信息已更新，请再点百家乐确认');
    }
    catch(e){if(current())notice(e.message,()=>restore(scene,expected));}
    finally{restoring=null;busy=false;}
  }
  setInterval(()=>{
    if(!eligible())return;
    const root=window.cc?.director?.getScene(),stack=root?[root]:[];
    while(stack.length){const n=stack.pop();if(!n.activeInHierarchy)continue;
      for(const c of n.components||n._components||[]){
        if(typeof c.onHotspotGame!=='function'||typeof c.updateUserInfo!=='function'||c._bjlCompanyView)continue;
        const old=c.onHotspotGame;
        c.onHotspotGame=function(k,...args){if(Number(k)===122&&eligible()&&(this.androidCurrentFloor?.()??this._lobbyFloor??1)===1)return enter(this);return old.call(this,k,...args);};
        c._bjlCompanyView=true;
        if(remembered())restore(c);

      }
      stack.push(...(n.children||[]));
    }
  },400);
})();

