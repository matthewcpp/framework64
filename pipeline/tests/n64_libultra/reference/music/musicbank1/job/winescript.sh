echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/erudnext 7.mid" "job/erudnext 7.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/erudnext 7.mid" "job/erudnext 7.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/erudnext 7.mid" "job/erudnext 7.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/erudnext 7.mid" "job/erudnext 7.cmp"
echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/gfaydark.mid" "job/gfaydark.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/gfaydark.mid" "job/gfaydark.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/gfaydark.mid" "job/gfaydark.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/gfaydark.mid" "job/gfaydark.cmp"
echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/runnyeye.mid" "job/runnyeye.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/runnyeye.mid" "job/runnyeye.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/runnyeye.mid" "job/runnyeye.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/runnyeye.mid" "job/runnyeye.cmp"
