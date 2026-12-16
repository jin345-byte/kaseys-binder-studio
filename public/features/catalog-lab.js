/* Kasey's Binder Studio v2.8.3 — one unified English TCG + Pokémon TCG Pocket library */
const KBSCatalogLab=(()=>{
  const DB_NAME='kaseyPocketCardCatalogV1';
  const DB_VERSION=1;
  const POCKET_SERIES='https://api.tcgdex.net/v2/en/series/tcgp';
  const SET_BASE='https://api.tcgdex.net/v2/en/sets/';
  const CARD_BASE='https://api.tcgdex.net/v2/en/cards/';

  let db=null,pocketCards=[],buildPromise=null,pocketState={ready:false,count:0,error:''};
  globalThis.KBSCatalogCards=[];

  const style=document.createElement('style');
  style.textContent='.pocket-source-badge{display:inline-flex;align-items:center;width:max-content;margin-top:4px;padding:2px 6px;border:1px solid currentColor;border-radius:999px;font-size:10px;font-weight:700;letter-spacing:.05em;opacity:.9}.card-item.is-pocket-card .item-copy strong{display:block}';
  document.head.appendChild(style);

  function openDb(){
    if(db)return Promise.resolve(db);
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open(DB_NAME,DB_VERSION);
      req.onupgradeneeded=()=>{
        const d=req.result;
        if(!d.objectStoreNames.contains('cards')){
          const s=d.createObjectStore('cards',{keyPath:'id'});
          s.createIndex('catalog','catalog',{unique:false});
          s.createIndex('setId','setId',{unique:false});
          s.createIndex('nameLower','nameLower',{unique:false});
        }
        if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta',{keyPath:'key'});
      };
      req.onsuccess=()=>{db=req.result;resolve(db)};
      req.onerror=()=>reject(req.error||new Error('Could not open Pocket library'));
    });
  }

  function store(name,mode='readonly'){return db.transaction(name,mode).objectStore(name)}
  function put(name,value){return new Promise((res,rej)=>{const r=store(name,'readwrite').put(value);r.onsuccess=()=>res(value);r.onerror=()=>rej(r.error)})}
  function getMeta(key){return new Promise((res,rej)=>{const r=store('meta').get(key);r.onsuccess=()=>res(r.result||null);r.onerror=()=>rej(r.error)})}
  function getAllPocket(){return new Promise((res,rej)=>{const r=store('cards').index('catalog').getAll('pocket');r.onsuccess=()=>res((r.result||[]).map(withSearchKeys));r.onerror=()=>rej(r.error)})}
  async function replacePocket(rows){
    await openDb();
    const old=await getAllPocket().catch(()=>[]);
    const tx=db.transaction('cards','readwrite'),s=tx.objectStore('cards');
    old.forEach(x=>s.delete(x.id));
    rows.forEach(x=>s.put(withSearchKeys(x)));
    await new Promise((res,rej)=>{tx.oncomplete=res;tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error)});
    pocketCards=rows.map(withSearchKeys);
  }

  function imageCandidates(base){
    const b=String(base||'').replace(/\/(high|low)\.(?:webp|png|jpe?g)$/i,'');
    if(!b)return [];
    return [`${b}/high.webp`,`${b}/low.webp`,`${b}/high.png`,`${b}/low.png`,`${b}/high.jpg`,`${b}/low.jpg`].filter((x,i,a)=>a.indexOf(x)===i);
  }

  function normalizePocket(c,setBrief,detail){
    const imgs=imageCandidates(c.image);
    const rawSet=String(setBrief.id||'unknown');
    const displaySet=setBrief.name||detail?.name||rawSet;
    return withSearchKeys({
      id:`pocket:${c.id}`,
      primaryId:c.id,
      tcgdexId:c.id,
      sourceKey:`pocket:${c.id}`,
      language:'en',
      catalog:'pocket',
      catalogLabel:'TCG Pocket',
      source:'tcgdex-pocket',
      name:c.name||'Unknown card',
      originalName:c.name||'',
      localId:String(c.localId??''),
      setId:`pocket:${rawSet}`,
      rawSetId:`pocket:${rawSet}`,
      setName:`TCG Pocket · ${displaySet}`,
      series:'Pokémon TCG Pocket',
      releaseDate:detail?.releaseDate||'',
      illustrator:c.illustrator||'',
      artist:c.illustrator||'',
      rarity:c.rarity||'',
      supertype:c.category||c.type||'',
      subtypes:[],
      pokedexNumbers:Array.isArray(c.dexId)?c.dexId:[],
      imageHigh:imgs[0]||'',
      imageLow:imgs[1]||imgs[0]||'',
      imageFallbacks:imgs,
      imageSource:'TCGdex Pocket',
      kind:'card'
    });
  }

  async function mapPocketLimit(items,limit,fn){
    const out=new Array(items.length);let nextIndex=0;
    await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
      while(nextIndex<items.length){const i=nextIndex++;out[i]=await fn(items[i],i);}
    }));
    return out;
  }
  async function fetchPocketSet(setBrief){
    const detail=await fetchJsonWithRetry(SET_BASE+encodeURIComponent(setBrief.id),{retries:4,baseDelay:650});
    const briefs=Array.isArray(detail?.cards)?detail.cards:[];
    let detailFailures=0;
    const cards=await mapPocketLimit(briefs,8,async card=>{
      if(!card?.id)return card;
      try{
        const full=await fetchJsonWithRetry(CARD_BASE+encodeURIComponent(card.id),{retries:3,baseDelay:450});
        return {...card,...full};
      }catch(e){detailFailures++;return card;}
    });
    if(detailFailures)console.warn(`Pocket ${setBrief.id}: ${detailFailures} card detail records could not be enriched`);
    return cards.map(c=>normalizePocket(c,setBrief,detail));
  }

  async function buildPocket(){
    if(buildPromise)return buildPromise;
    buildPromise=(async()=>{
      const series=await fetchJsonWithRetry(POCKET_SERIES,{retries:4,baseDelay:700});
      const sets=Array.isArray(series?.sets)?series.sets:[];
      if(!sets.length)throw new Error('Pocket set catalog was empty');
      const cached=await getAllPocket().catch(()=>[]);
      const chunks=new Array(sets.length);let next=0,done=0,failed=0;
      const workers=Array.from({length:Math.min(3,sets.length)},async()=>{
        while(next<sets.length){
          const i=next++,set=sets[i];
          try{chunks[i]=await fetchPocketSet(set);}
          catch(e){
            failed++;
            const cachedSetId=`pocket:${set?.id||''}`;
            chunks[i]=cached.filter(c=>c.setId===cachedSetId);
            console.warn('Pocket set refresh failed; preserving cached cards',set?.id,e?.message||e);
          }
          done++;
          setMasterStatus(`Adding TCG Pocket… ${done}/${sets.length} sets`,`${masterCards.length.toLocaleString()} English cards cached`);
          const health=document.querySelector('#masterLibraryHealth');
          if(health)health.textContent=`Unified library · Pocket ${done}/${sets.length} sets${failed?` · ${failed} refresh failures`:''}`;
        }
      });
      await Promise.all(workers);
      const rows=chunks.flat().filter(Boolean);
      if(!rows.length)throw new Error('Pocket catalog is temporarily unavailable');
      await replacePocket(rows);
      const error=failed?`${failed} Pocket set${failed===1?'':'s'} could not refresh; previously cached cards were retained where available.`:'';
      await put('meta',{key:'build:pocket',count:rows.length,completed:failed===0,setErrors:failed,updatedAt:Date.now()});
      pocketState={ready:failed===0,count:rows.length,error};
      return rows;
    })().finally(()=>{buildPromise=null});
    return buildPromise;
  }

  function englishCards(){return masterCards.filter(c=>c?.catalog!=='pocket'&&c?.source!=='tcgdex-pocket')}
  async function englishCatalogReady(){
    if(englishCards().length<=5000)return false;
    const meta=await masterGetAll('meta').catch(()=>[]);
    const sync=meta.find(x=>x?.key==='sync')||null;
    const progress=meta.find(x=>x?.key==='raw-sync-progress')||null;
    return Boolean((progress?.completed||sync?.source==='pokemon-tcg-raw-github')&&Number(sync?.setErrors||0)===0);
  }

  function rebuildUnifiedFilters(){
    const sets=new Map();
    for(const c of masterCards)if(c?.setId&&!sets.has(c.setId))sets.set(c.setId,c.setName||c.setId);
    masterSetOptions=[...sets].map(([id,name])=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
    renderSetFilter();
    loadArtists();
  }

  function mergePocketIntoMaster(){
    const english=englishCards();
    masterCards=[...english,...pocketCards];
    masterCardIndex=new Map(masterCards.map((c,i)=>[c.id,i]));
    globalThis.KBSCatalogCards=masterCards;
    masterReady=masterCards.length>0;
    rebuildUnifiedFilters();
    computeMasterHealth();
  }

  function decorateUnifiedCards(){
    document.querySelectorAll('#cards .card-item').forEach(el=>{
      const c=cards.find(x=>x.id===el.dataset.id)||masterCards.find(x=>x.id===el.dataset.id);
      if(!c||c.catalog!=='pocket')return;
      el.classList.add('is-pocket-card');
      const copy=el.querySelector('.item-copy');
      if(copy&&!copy.querySelector('.pocket-source-badge')){
        const badge=document.createElement('span');badge.className='pocket-source-badge';badge.textContent='TCG Pocket';copy.appendChild(badge);
      }
    });
  }

  const priorRenderCards=renderCards;
  renderCards=function(){const r=priorRenderCards.apply(this,arguments);queueMicrotask(decorateUnifiedCards);return r;};
  const priorRenderStable=renderAllCardsStable;
  renderAllCardsStable=function(){const r=priorRenderStable.apply(this,arguments);queueMicrotask(decorateUnifiedCards);return r;};

  function syncSetSymbol(){
    const id=document.querySelector('#setFilter')?.value||'';
    if(!id.startsWith('pocket:'))return;
    const frame=document.querySelector('#setSymbolFrame'),img=document.querySelector('#setSymbolPreview');
    if(frame)frame.hidden=true;if(img)img.removeAttribute('src');
  }
  document.querySelector('#setFilter')?.addEventListener('change',()=>queueMicrotask(syncSetSymbol));

  async function loadCache(){
    await openDb();
    pocketCards=await getAllPocket().catch(()=>[]);
    const meta=await getMeta('build:pocket').catch(()=>null);
    const setErrors=Number(meta?.setErrors||0);
    pocketState={
      ready:Boolean(meta?.completed&&setErrors===0&&pocketCards.length),
      count:pocketCards.length,
      error:setErrors?`${setErrors} Pocket set${setErrors===1?'':'s'} need a refresh.`:''
    };
    mergePocketIntoMaster();
  }

  const coreLoadMasterFromDb=loadMasterFromDb;
  loadMasterFromDb=async function(){
    const result=await coreLoadMasterFromDb.apply(this,arguments);
    if(pocketCards.length)mergePocketIntoMaster();
    return result;
  };

  const coreRunCardSearch=runCardSearch;
  runCardSearch=async function(){
    const name=document.querySelector('#subject')?.value.trim()||'';
    const setId=document.querySelector('#setFilter')?.value||'';
    const artist=document.querySelector('#artistFilter')?.value||'';
    const hasFullEnglish=englishCards().length>5000;

    // Once the unified local index is ready, never send set/artist searches to an
    // English-only live API. Pocket sets and artists are first-class local records.
    if(hasFullEnglish || setId.startsWith('pocket:')){
      cards=localMasterMatches().slice(0,MASTER_PAGE_SIZE).map(c=>({...c}));
      renderCards();
      const h=document.querySelector('#masterLibraryHealth');
      if(h)h.textContent=`${masterCards.length.toLocaleString()} unified cards · ${cards.length.toLocaleString()} shown`;
      return;
    }

    await coreRunCardSearch.apply(this,arguments);
    // Before first full build, merge any already-cached Pocket matches into live English results.
    if(pocketCards.length&&(name.length>=2||setId||artist)){
      const pocketMatches=localMasterMatches().filter(c=>c.catalog==='pocket');
      cards=mergeUniqueRows(cards,pocketMatches).slice(0,MASTER_PAGE_SIZE);
      renderCards();
    }
  };

  const coreBuildMasterLibrary=buildMasterLibrary;
  buildMasterLibrary=async function(){
    if(masterSyncing)return;
    const englishReady=await englishCatalogReady();
    if(englishReady&&pocketState.ready){
      await updateLibrarySetupButton().catch(()=>{});
      if(typeof toast==='function')toast('Unified Card Library is already ready.');
      return;
    }
    // If English is already complete but Pocket is missing/partial, repair only Pocket.
    if(!englishReady)await coreBuildMasterLibrary();
    if(!pocketState.ready){
      try{await buildPocket();}
      catch(e){
        pocketState={ready:false,count:pocketCards.length,error:e?.message||String(e)};
        console.warn('Pocket catalog build deferred:',pocketState.error);
      }
    }
    if(pocketCards.length)mergePocketIntoMaster();
    await updateLibrarySetupButton().catch(()=>{});
  };

  const coreUpdateButton=updateLibrarySetupButton;
  updateLibrarySetupButton=async function(){
    await coreUpdateButton.apply(this,arguments);
    const label=document.querySelector('#libraryBuildLabel'),hint=document.querySelector('#libraryBuildHint');
    const btn=document.querySelector('#syncMasterLibrary');
    const englishCount=englishCards().length;
    const total=englishCount+pocketCards.length;
    const englishReady=await englishCatalogReady();
    const unifiedReady=englishReady&&pocketState.ready;
    if(label)label.textContent=unifiedReady?'Unified Library Ready':englishReady?'Retry Pocket Catalog':'Build Card Library';
    if(hint){
      if(unifiedReady)hint.textContent=`${total.toLocaleString()} cards · English + Pocket · one unified search`;
      else if(englishReady&&pocketState.error)hint.textContent=`English ready · Pocket needs retry · ${pocketState.error}`;
      else hint.textContent=`English ${englishCount.toLocaleString()} · Pocket ${pocketCards.length.toLocaleString()}`;
    }
    if(btn)btn.disabled=unifiedReady||masterSyncing;
  };

  globalThis.KBSIsPocketSet=id=>String(id||'').startsWith('pocket:');
  openDb().then(loadCache).then(()=>updateLibrarySetupButton().catch(()=>{})).catch(e=>console.warn('Pocket cache unavailable',e));
  return{getCards:()=>masterCards,buildPocket,get pocketState(){return {...pocketState}}};
})();
