export const categories = ['Flood', 'Landslide', 'Fire', 'Storm', 'Industrial accident', 'Road emergency', 'Other'];
export const severities = ['Critical', 'High', 'Medium', 'Low'];
export const actions = {
  'Pending verification': [
    { name: 'verify', field: 'safety', label: 'Safety instructions', button: 'Verify and publish alert' },
    { name: 'reject', field: 'reason', label: 'Rejection reason', button: 'Reject report' },
  ],
  Verified: [{ name: 'dispatch', field: 'team', label: 'Response team', button: 'Dispatch team' }],
  'Response dispatched': [
    { name: 'control', field: 'note', label: 'Status update', button: 'Mark under control' },
  ],
  'Under control': [{ name: 'close', field: 'note', label: 'Closure summary', button: 'Close incident' }],
};

actions['Under investigation'] = actions['Pending verification'];
export const verificationPending = incident => ['Pending verification','Under investigation'].includes(incident.status);
export const activeAlerts = incidents => incidents.filter(incident => incident.safety && incident.status !== 'Closed');

const endpoint = '/api/incidents';

async function request(path, options) {
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || 'Request failed.');
    error.status = response.status;
    throw error;
  }
  return payload;
}

function post(path, data, signal) {
  return request(path, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export const fetchIncidents = signal => request(endpoint, { signal });
export const fetchAlerts = signal => request('/api/alerts', { signal });
export const fetchSession = signal => request('/api/session', { signal });
export const fetchOptions = signal => request('/api/options', { signal });
export const fetchTeams = signal => request('/api/teams', { signal });
export const fetchAdministration = signal => request('/api/admin', { signal });
export const signIn = data => post('/api/login', data);
export const register = data => post('/api/register', data);
export const signOut = () => post('/api/logout', {});
export const submitIncident = (report, signal) => post(endpoint, report, signal);
export const applyIncidentAction = (id, action, data) => post(`${endpoint}/${id}/${action}`, data);
export const saveAdministration = (action, data) => post(`/api/admin/${action}`, data);
export { post, request };
