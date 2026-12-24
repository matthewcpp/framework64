echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/freportn 5.mid" "job/freportn 5.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/freportn 5.mid" "job/freportn 5.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/freportn 5.mid" "job/freportn 5.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/freportn 5.mid" "job/freportn 5.cmp"
echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/qeynos6.mid" "job/qeynos6.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/qeynos6.mid" "job/qeynos6.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/qeynos6.mid" "job/qeynos6.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/qeynos6.mid" "job/qeynos6.cmp"
echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/wakening.mid" "job/wakening.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/wakening.mid" "job/wakening.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/wakening.mid" "job/wakening.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/wakening.mid" "job/wakening.cmp"
