// Roda antes da primeira pintura (FEAT-023): já liga html.ai-compact-* pela largura da janela,
// para a página não nascer com colunas que o script principal recolheria logo em seguida.
// (Os painéis abertos entram na conta no primeiro "nav", quando cada um restaura o seu estado.)
import { syncCompactClasses } from "./ai-chat-resize"

syncCompactClasses()
