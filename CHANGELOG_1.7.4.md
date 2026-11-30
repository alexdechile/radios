# Radios App - Versión 1.7.4

## 🎧 Nueva Integración de Podcasts

### Características Principales:
- **Búsqueda de podcasts** por título, tema o artista
- **Reproducción** en el reproductor Plyr existente
- **Sistema de favoritos** ⭐ para guardar episodios
- **Grid de resultados** con título, descripción y duración
- **Selector de episodios** para elegir qué escuchar

### Actualizaciones Técnicas:
- Endpoint API `/api/podcast-search` añadido en `server.py`
- Service Worker actualizado a v1.7.4 para cache-busting
- Todas las assets tienen versión `?v=1.7.4` para forzar actualización

### Archivos Modificados:
- `server.py` - Nueva ruta `/api/podcast-search`
- `app.js` - Versión 1.7.4 con métodos de podcasts
- `sw.js` - Cache invalidation con nueva versión
- `index.html` - Assets versionados y estructura de podcasts

### Cómo Actualizar:
1. Reinicia el servidor: `python3 server.py`
2. Limpia cache del navegador (o usa modo incógnito)
3. Accede a `http://tus-dominio/radios` (o localhost:8000)
4. Haz clic en la tarjeta "🎧 Podcasts" en la toolbar superior

### Próximos desarrollos:
- Integración con Podcast Index API
- Categorías y géneros de podcasts
- Historial de reproducción
