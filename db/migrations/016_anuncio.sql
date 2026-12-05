-- Contato que chegou por anúncio "Clique para WhatsApp": a Meta não cobra as mensagens por até 7 dias.
ALTER TABLE leads ADD COLUMN anuncio_em timestamptz, ADD COLUMN anuncio_titulo text;
