-- Campo opcional de observação/detalhe para entradas (inflows)
ALTER TABLE inflows ADD COLUMN note TEXT NOT NULL DEFAULT '';
