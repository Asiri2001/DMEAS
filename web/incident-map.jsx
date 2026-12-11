import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const center = [7.87, 80.77];
const colors = { Critical: '#be172a', High: '#a8440b', Medium: '#89620d', Low: '#147866' };
const tiles = import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export const hasPublicPin = alert => Number.isFinite(alert.public_lat) && Number.isFinite(alert.public_lng);

export function IncidentMap({ alerts, selectedId }) {
  const container = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const markers = useRef(new Map());
  const [tilesFailed, setTilesFailed] = useState(false);

  useEffect(() => {
    const map = L.map(container.current, { scrollWheelZoom: false, minZoom: 5, zoomAnimation: false }).setView(center, 7);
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
      const marker = L.circleMarker([alert.public_lat, alert.public_lng], {
        radius: 9, color: '#fff', weight: 2, fillColor: colors[alert.severity] || '#075ca8', fillOpacity: 1,
      }).bindPopup(element).addTo(layer);
      markers.current.set(alert.id, marker);
    });
    if (points.length) {
      map.fitBounds(points.map(item => [item.public_lat, item.public_lng]), { padding: [24, 24], maxZoom: 10, animate: false });
    } else {
      map.setView(center, 7, { animate: false });
    }
  }, [alerts]);

  useEffect(() => {
    const marker = markers.current.get(selectedId?.id);
    if (!marker) return;
    mapRef.current.setView(marker.getLatLng(), Math.max(mapRef.current.getZoom(), 10), { animate: false });
    marker.openPopup();
  }, [alerts, selectedId]);

  return (
    <div className="map-container">
      <div className="incident-map" ref={container} role="region" aria-label="Map of published incident locations" />
      {tilesFailed && <p className="muted" role="status">The map background is unavailable. The incident list is still available.</p>}
    </div>
  );
}
