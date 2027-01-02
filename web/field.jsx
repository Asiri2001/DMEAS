import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { post, request } from './incident.js';
import './field.css';

export function useLayers(officer) {
  const [layers,set] = useState(null);
  useEffect(()=>{
    if (!officer) return;
    let active=true,timer;
    async function poll(){
      try {
        const result=document.hidden ? null : await request('/api/field',{signal:AbortSignal.timeout(8000)});
        if(active) set(result);
      } catch { if(active) set(null); }
      if(active) timer=setTimeout(poll,5000);
    }
    poll();
    return ()=>{ active=false; clearTimeout(timer); };
  },[officer]);
  return officer ? layers : null;
}

export function Sharing({id}) {
  const [on,set]=useState(false);
  const [message,show]=useState('');
  useEffect(()=>{
    if(!on) return;
    let active=true, pending=Promise.resolve(), timer;
    const stop=()=>set(false);
    function failed(){
      if(active){show('Location unavailable. Sharing stopped.');stop();}
    }
    function poll(){
      navigator.geolocation.getCurrentPosition(({coords:c})=>{
        if(!active) return;
        pending=post('/api/field',{id,action:'share',public_lat:c.latitude,public_lng:c.longitude,accuracy:c.accuracy})
          .then(()=>{
            if(!active) return;
            show('Sharing · ±'+Math.round(c.accuracy)+' m · '+new Date().toLocaleTimeString());
            timer=setTimeout(poll,15000);
          }).catch(failed);
      },failed,{maximumAge:5000,timeout:15000,enableHighAccuracy:true});
    }
    poll();
    document.addEventListener('visibilitychange',stop);
    window.addEventListener('pagehide',stop);
    return ()=>{
      active=false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',stop);
      window.removeEventListener('pagehide',stop);
      pending.then(()=>fetch('/api/field',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'stop'})})).catch(()=>{});
    };
  },[on,id]);
  if(!navigator.geolocation) return null;
  return <div className="sharing">
    <p>{id?'Share GPS with officers handling this incident':'Send GPS to DMEAS for nearby notifications instead of using your saved area'} while this view stays open. The latest fix expires after 90 seconds.</p>
    <button className="secondary" type="button" onClick={()=>{show('');set(!on)}}>{on?'Stop sharing GPS':id?'Share unit GPS':'Share GPS for notifications'}</button>
    <small role="status">{message}</small>
  </div>;
}

function Editor({incident}) {
  const [points,set]=useState([]);
  const [message,show]=useState('');
  const [busy,lock]=useState(false);
  const [route,update]=useState(incident.route);
  const ref=useRef(), layer=useRef();
  const {public_lat:lat,public_lng:lng,radius,id}=incident;
  useEffect(()=>update(incident.route),[incident.route]);
  useEffect(()=>{
    const map=L.map(ref.current).setView([lat,lng],13);
    L.tileLayer(import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap contributors'}).addTo(map);
    L.circle([lat,lng],{radius:radius*1000,color:'#be172a',interactive:false}).addTo(map);
    layer.current=L.layerGroup().addTo(map);
    map.on('click',({latlng:p})=>set(old=>old.length<60?[...old,[p.lat,p.lng]]:old));
    return ()=>map.remove();
  },[lat,lng,radius]);
  useEffect(()=>{
    const group=layer.current.clearLayers();
    if(route) L.polyline(route.points,{color:'#087656'}).addTo(group);
    L.polyline(points,{dashArray:'6 4'}).addTo(group);
    points.forEach((point,i)=>L.circleMarker(point,{radius:5}).bindTooltip(String(i+1)).addTo(group));
  },[points,route]);
  async function save(action,form){
    lock(true);
    try {
      const result=await post('/api/field',{id,action,points,approved:!!form,...(form?Object.fromEntries(new FormData(form)):{})});
      update(result.route);set([]);form?.reset();show(form?'Route published.':'Route withdrawn.');
    } catch(e){show(e.message)}
    finally {lock(false)}
  }
  return <div className="route-editor">
    {route && <p>{route.title} · Until {new Date(route.expires*1000).toLocaleString()} <button onClick={()=>save('withdraw')} disabled={busy}>Withdraw route</button></p>}
    <p>Tap each waypoint in travel order, from start to destination. Blue segments connect taps directly. Verify every segment against the authorised route before publishing.</p>
    <div ref={ref} style={{height:300}} />
    <button className="secondary" disabled={!points.length} onClick={()=>set(points.slice(0,-1))}>Undo point ({points.length})</button>
    <form onSubmit={e=>{e.preventDefault();save('publish',e.currentTarget)}}>
      <label>Public route name<input name="title" required maxLength="160" /></label>
      <label>Approval source or reference<input name="source" required maxLength="160" /></label>
      <label className="check-row"><input key={JSON.stringify(points)} type="checkbox" required /> I verified this path and approve its publication for six hours.</label>
      <button disabled={busy || points.length<2}>{route?'Replace route':'Publish route'}</button>
    </form>
    <p role="status">{message}</p>
  </div>;
}

export function RouteEditor({incident}){
  const [open,set]=useState(false);
  return <><button className="secondary" aria-expanded={open} onClick={()=>set(!open)}>Manage evacuation route</button>
    {open && <Editor key={[incident.public_lat,incident.public_lng,incident.radius].join()} incident={incident}/>}</>;
}
