# Rollback of 20261225120000_connector_origin

`knowledge_origin.connector` and `source_kind.connected` cannot be dropped: PostgreSQL has no
`ALTER TYPE … DROP VALUE`. Unused, they are inert, so older code keeps working. Before rolling
back the application, make sure no row uses them:

    select count(*) from public.proposals where origin = 'connector';
    select count(*) from public.sources where kind = 'connected';

If rows exist, keep the values: the knowledge was approved by the owner and stays readable.
