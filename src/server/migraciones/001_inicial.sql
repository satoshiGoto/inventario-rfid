create table productos (
  id serial primary key,
  nombre text not null,
  sku text not null unique,
  uid_etiqueta text not null unique,
  stock integer not null default 0 check (stock >= 0),
  creado_en timestamptz not null default now()
);

create table movimientos (
  id serial primary key,
  producto_id integer null references productos(id) on delete cascade,
  uid_etiqueta text not null,
  tipo text not null check (tipo in ('entrada', 'salida')),
  resultado text not null check (resultado in ('ok', 'sin_stock', 'etiqueta_nueva')),
  origen text not null check (origen in ('lector', 'simulador')),
  creado_en timestamptz not null default now()
);

create index movimientos_creado_en_idx on movimientos (creado_en desc);

create table lector (
  id integer primary key check (id = 1),
  modo text not null check (modo in ('entrada', 'salida'))
);

insert into lector (id, modo) values (1, 'entrada');
