BEGIN;

INSERT INTO football_matches (
  venue_name,
  neighborhood,
  address,
  starts_at,
  duration_minutes,
  format,
  age_group,
  capacity,
  booked_count,
  price_halalas,
  compare_at_price_halalas,
  status,
  referee_included,
  water_included,
  image_url,
  image_urls,
  is_demo
)
SELECT
  'Al Malqa Arena',
  'Al Malqa, Riyadh',
  'King Abdulaziz Road, Al Malqa, Riyadh',
  now() + interval '1 year',
  120,
  '7v7',
  '13-16',
  14,
  0,
  0,
  0,
  'published',
  true,
  true,
  'match-card',
  '[]'::jsonb,
  true
WHERE NOT EXISTS (
  SELECT 1
  FROM football_matches
  WHERE venue_name = 'Al Malqa Arena'
    AND neighborhood = 'Al Malqa, Riyadh'
    AND is_demo = true
);

COMMIT;
