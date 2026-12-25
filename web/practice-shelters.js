// Synthetic points for UI exercises only. Never use for routing or emergency response.
const points = {
  'Ampara': [7.379, 81.78],
  'Anuradhapura': [8.405, 80.503],
  'Badulla': [7.072, 81.142],
  'Batticaloa': [7.787, 81.601],
  'Colombo': [6.838, 79.957],
  'Galle': [6.147, 80.316],
  'Gampaha': [7.109, 80.015],
  'Hambantota': [6.237, 81.2],
  'Jaffna': [9.746, 80.103],
  'Kalutara': [6.643, 80.075],
  'Kandy': [7.366, 80.721],
  'Kegalle': [7.167, 80.436],
  'Kilinochchi': [9.453, 80.501],
  'Kurunegala': [7.558, 80.45],
  'Mannar': [9.061, 79.813],
  'Matale': [7.542, 80.715],
  'Matara': [6.028, 80.64],
  'Monaragala': [6.81, 81.188],
  'Mullaitivu': [9.243, 80.75],
  'Nuwara Eliya': [7.054, 80.87],
  'Polonnaruwa': [8.024, 81.099],
  'Puttalam': [8.108, 79.929],
  'Ratnapura': [6.767, 80.482],
  'Trincomalee': [8.644, 81.15],
  'Vavuniya': [8.842, 80.59],
};

export const practiceShelters = Object.entries(points).map(([district, [lat, lng]]) => ({
  id: 'practice-' + district, name: 'Practice only · ' + district, kind: 'Shelter',
  district, lat, lng, practice: true,
}));
