(function(){
  var SHA='3ef4c33fa38edb856d0c5d0a2c7ca577aed29e00d88ca17160d213f613bc8f7e',KEY='lorenics-member-v1',q=function(s){return document.querySelector(s);};
  var f=q('#kf'),inp=q('#k'),msg=q('#km'),ask=q('#ask'),done=q('#done'),M=JSON.parse(f.getAttribute('data-msg')),hash=(async k => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('fa-world-student:' + String(k).normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '')))), x => x.toString(16).padStart(2, '0')).join(''));
  function read(){try{return JSON.parse(localStorage.getItem(KEY)||'{}')||{};}catch(e){return {};}}
  function save(o){try{localStorage.setItem(KEY,JSON.stringify(o));}catch(e){}}
  function show(ok){ask.hidden=ok;done.hidden=!ok;if(ok){var s=done.querySelector('.go');if(s)s.focus();}}
  function say(t,wait){msg.textContent=t;msg.className='msg'+(wait?' wait':'');}
  var busy=false;
  function tryKey(k){
    busy=true;inp.classList.remove('bad');say(M.wait,true);
    hash(k).then(function(h){busy=false;
      if(SHA&&h===SHA){save({key:k,ok:true,at:Date.now(),h:SHA});say('');show(true);}
      else{say(M.none);inp.classList.add('bad');inp.focus();}
    },function(){busy=false;say(M.old);});
  }
  f.addEventListener('submit',function(e){
    e.preventDefault();if(busy)return;var k=inp.value.trim();
    if(!k){inp.classList.remove('bad');say(M.empty);inp.focus();return;}
    tryKey(k);
  });
  q('#again').addEventListener('click',function(){show(false);inp.value='';say('');inp.focus();});
  var m=read(),a='';
  try{a=decodeURIComponent((/^#k=(.+)$/.exec(location.hash)||[])[1]||'').trim();if(a)history.replaceState(null,'',location.pathname+location.search);}catch(e){}
  if(m.ok&&SHA&&m.h===SHA)show(true);
  else if(a){inp.value=a;tryKey(a);}
})();
