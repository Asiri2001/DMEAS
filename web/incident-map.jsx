import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const center = [7.87, 80.77];
const colors = { Critical: '#be172a', High: '#a8440b', Medium: '#89620d', Low: '#147866' };
const tiles = import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export const hasPublicPin = alert => Number.isFinite(alert.public_lat) && Number.isFinite(alert.public_lng);

const noFacilities = [];
export function IncidentMap({ alerts, selectedId, facilities = noFacilities }) {
  const container = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const markers = useRef(new Map());
  const [tilesFailed, setTilesFailed] = useState(false);

  useEffect(() => {
    const map = L.map(container.current, { scrollWheelZoom: true, minZoom: 5, zoomAnimation: false }).setView(center, 7);
    const layer = L.layerGroup().addTo(map);
    const basemap = L.tileLayer(tiles, { attribution, maxZoom: 19 });
    basemap.on('tileerror', () => setTilesFailed(true));
    basemap.on('load', () => {
      if (container.current?.querySelector('.leaflet-tile-loaded')) setTilesFailed(false);
    });
    basemap.addTo(map);
    const resize = new ResizeObserver(() => {
      if (mapRef.current === map) map.invalidateSize({ pan: false });
    });
    resize.observe(container.current);
    mapRef.current = map;
    layerRef.current = layer;
    return () => {
      resize.disconnect();
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    const layer = layerRef.current;
    const map = mapRef.current;
    layer.clearLayers();
    markers.current.clear();
    const points = alerts.filter(hasPublicPin);
    points.forEach(alert => {
      const element = document.createElement('div');
      const link = document.createElement('a');
      link.href = `#alert/${alert.id}`;
      link.textContent = `${alert.severity} · ${alert.category} alert`;
      element.append(link);
      if (alert.affected_area) {
        const area = document.createElement('p');
        area.textContent = alert.affected_area;
        element.append(area);
      }
      if (alert.radius) L.circle([alert.public_lat,alert.public_lng], {
        radius:alert.radius * 1000, color:colors[alert.severity], weight:1, interactive:false,
      }).addTo(layer);
      const marker = L.circleMarker([alert.public_lat, alert.public_lng], {
        radius: 9, color: '#fff', weight: 2, fillColor: colors[alert.severity] || '#075ca8', fillOpacity: 1,
      }).bindPopup(element).addTo(layer);
      markers.current.set(alert.id, marker);
    });
    for (const facility of facilities) {
      const label = document.createElement('strong');
      label.textContent = facility.kind + ' · ' + facility.name + ' · ' + facility.district;
      const popup = document.createElement('div');
      popup.append(label, document.createElement('br'), facility.practice ? 'Fictional point. Do not travel here.' : 'Availability unconfirmed.');
      if (facility.source) {
        const link = document.createElement('a');
        link.href = facility.source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'OpenStreetMap record';
        popup.append(document.createElement('br'), link);
      }
      const icon = L.divIcon({className:'facility-icon '+facility.kind.toLowerCase()+(facility.practice ? ' practice' : ''),html:facility.practice ? 'T' : facility.kind[0],iconSize:[24,24]});
      const marker = L.marker([facility.lat,facility.lng],{icon,title:label.textContent, zIndexOffset:-500}).addTo(layer).bindPopup(popup);
      markers.current.set('facility-'+facility.id, marker);
    }
    if (points.length || facilities.length) {
      map.fitBounds([...points.map(item => [item.public_lat, item.public_lng]), ...facilities.map(item => [item.lat,item.lng])], { padding: [24, 24], maxZoom: 10, animate: false });
    } else {
      map.setView(center, 7, { animate: false });
    }
  }, [alerts, facilities]);

  useEffect(() => {
    const marker = markers.current.get(selectedId?.id);
    if (!marker) return;
    mapRef.current.setView(marker.getLatLng(), Math.max(mapRef.current.getZoom(), 10), { animate: false });
    marker.openPopup();
  }, [alerts, facilities, selectedId]);

  return (
    <div className="map-container">
      {facilities.some(f => f.practice) && <div className="practice-note">Practice layer active · T pins are fictional</div>}
      <div className="incident-map" ref={container} role="region" aria-label="Map of published incident locations" />
      {tilesFailed && <p className="muted" role="status">The map background is unavailable. The incident list is still available.</p>}
    </div>
  );
}

export function PinPicker({ value, onChange }) {
  const container = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    const instance = L.map(container.current,{scrollWheelZoom:true}).setView(center,7);
    map.current = instance;
    L.tileLayer(tiles,{attribution,maxZoom:19}).addTo(instance);
    instance.on('click', e => change.current(e.latlng));
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(container.current);
    return () => { resize.disconnect(); instance.remove(); };
  },[]);
  useEffect(() => {
    marker.current?.remove();
    if (!value) return;
    const point = L.marker(value,{draggable:true,icon:L.divIcon({
      className:'selected-point',html:'',iconSize:[22,22],
    })}).addTo(map.current);
    point.on('dragend', () => change.current(point.getLatLng()));
    marker.current = point;
    map.current.panTo(value);
  },[value]);
  return <div><div ref={container} className="pin-picker" aria-label="Select location" />
    <p className="muted">{value ? value.lat.toFixed(5)+', '+value.lng.toFixed(5)+' · Drag to adjust' : 'Click the map to place a pin.'}</p></div>;
}
