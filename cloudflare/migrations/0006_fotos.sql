-- Galeria de fotos do perfil (JSON com até 6 data URLs); avatar_data segue sendo a foto principal
ALTER TABLE profiles ADD COLUMN photos TEXT;
