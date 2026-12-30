-- The application uses photopilot_dev. Migration tests deliberately use a
-- separate database because they downgrade to base and would otherwise erase
-- a developer's working schema.
CREATE DATABASE photopilot_ci;
