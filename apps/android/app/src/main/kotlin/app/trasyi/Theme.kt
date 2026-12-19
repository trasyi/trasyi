package app.trasyi

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// -----------------------------------------------
// Night theme, consistent with the web dashboard.
// -----------------------------------------------
private val NightColors = darkColorScheme(
    primary = Color(0xFFE8B34B),
    onPrimary = Color(0xFF1A1405),
    secondary = Color(0xFF8FA3C8),
    background = Color(0xFF0B1020),
    onBackground = Color(0xFFE6EAF2),
    surface = Color(0xFF141B30),
    onSurface = Color(0xFFE6EAF2),
    surfaceVariant = Color(0xFF1C2742),
    onSurfaceVariant = Color(0xFFB9C4DA),
    error = Color(0xFFFF8A80),
)

@Composable
fun TrasyiTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = NightColors, content = content)
}
