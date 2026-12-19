# kotlinx-serialization generated serializers are referenced reflectively
# by the plugin runtime; keep them.
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers class app.trasyi.logic.** {
    *** Companion;
}
-keepclasseswithmembers class app.trasyi.logic.** {
    kotlinx.serialization.KSerializer serializer(...);
}
