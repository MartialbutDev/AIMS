import { useCallback, useState } from 'react'
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { Ionicons } from '@expo/vector-icons'
import { useTheme } from '../../../src/context/ThemeContext'
import { directPlacementService as service } from '../../../src/services/directPlacement.service'
import type { DirectPlacement } from '../../../src/services/directPlacement.service'
import { notificationService } from '../../../src/services/notification.service'

function label(p: DirectPlacement) {
  if (!['pending','released'].includes(p.status)) return p.status.replace(/_/g,' ')
  if (p.deployment?.status === 'deployed') return 'Officially deployed'
  if (p.deployment?.status === 'completed') return 'Internship completed'
  if (!p.coordinator_ready) return 'Coordinator assignment needs review'
  if (!p.partnership_ready) return 'Pending partnership review'
  if (p.student_decision !== 'acknowledged') return 'Your acknowledgement is needed'
  if (p.combined_letter_required && (!p.application_status || ['pending', 'reviewing'].includes(p.application_status))) return 'Coordinator preparing the placement letter'
  if (p.application_status === 'accepted' && p.acceptance_letter && p.acceptance_letter.status !== 'verified') return 'Accepted · Acceptance Letter required'
  if (p.application_status === 'accepted') return 'Complete pre-deployment requirements'
  return 'Awaiting company decision'
}
export default function DirectPlacementsScreen() {
  const { placement } = useLocalSearchParams<{ placement?: string }>()
  const { colors, isDark } = useTheme()
  const [result,setResult] = useState<{items:DirectPlacement[];total:number;limit:number}|null>(null),[page,setPage]=useState(1)
  const [loading,setLoading]=useState(true),[refreshing,setRefreshing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [selected,setSelected]=useState<DirectPlacement|null>(null),[declining,setDeclining]=useState(false),[reason,setReason]=useState('')
  useFocusEffect(useCallback(() => {
    if (!placement) return
    let active = true
    setBusy(true)
    service.detail(placement).then(result => {
      if (!active) return
      setSelected(result)
      setDeclining(false)
      setReason('')
    }).catch(() => {
      if (active) setError('Could not open this placement.')
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [placement]))
  const selectedId = selected?.id
  useFocusEffect(useCallback(() => {
    if (!selectedId) return
    let active = true
    void notificationService.getActivitySections().then(sections => {
      if (!active) return
      const ids = sections.placements?.unread.filter(alert => alert.record_id === selectedId).map(alert => alert.id) ?? []
      return notificationService.markActivityRead(ids)
    }).catch(() => { /* Keep unread until the next successful view. */ })
    return () => { active = false }
  }, [selectedId]))
  useFocusEffect(useCallback(() => { let active=true;setLoading(true);service.list(page).then(data=>{if(active){setResult(data);setError('')}}).catch(e=>{if(active)setError(e.response?.data?.detail||'Could not load direct placements.')}).finally(()=>{if(active)setLoading(false)});return()=>{active=false} },[page]))
  async function refresh() {setRefreshing(true);try{setResult(await service.list(page));if(selected)setSelected(await service.detail(selected.id));setError('')}catch(e:any){setError(e.response?.data?.detail||'Could not refresh placements.')}finally{setRefreshing(false)}}
  async function open(id:string){setBusy(true);try{setSelected(await service.detail(id));setDeclining(false);setReason('');setError('')}catch(e:any){setError(e.response?.data?.detail||'Could not open placement.')}finally{setBusy(false)}}
  async function decide(decision:'acknowledge'|'decline'){if(!selected||busy)return;setBusy(true);try{setSelected(await service.decide(selected.id,decision,reason));setResult(await service.list(page));setDeclining(false);setReason('')}catch(e:any){Alert.alert('Placement decision',e.response?.data?.detail||'Could not save your decision.')}finally{setBusy(false)}}
  const active=selected&&['pending','released'].includes(selected.status),started=selected?.deployment&&['deployed','completed'].includes(selected.deployment.status)
  const button=(title:string,action:()=>void,disabled=false)=><TouchableOpacity accessibilityRole="button" onPress={action} disabled={disabled} style={[styles.button,{backgroundColor:colors.accent,opacity:disabled?.5:1}, isDark && { backgroundColor: Boolean(disabled) ? colors.surfaceTertiary : colors.accent }]}><Text style={[{color:colors.onAccent,fontWeight:'700',fontSize:13}, isDark && { color: (Boolean(disabled) ? colors.textSecondary : colors.onAccent) }]}>{title}</Text></TouchableOpacity>
  return <View style={[styles.screen,{backgroundColor:colors.background}]}><StatusBar style={isDark?'light':'dark'}/><View style={styles.header}><TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" onPress={()=>{if(selected){setSelected(null);setDeclining(false)}else router.back()}}><Ionicons name="arrow-back" size={24} color={colors.textPrimary}/></TouchableOpacity><Text style={[styles.heading,{color:colors.textPrimary}]}>Direct placements</Text></View><ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent}/>}>
    <View style={styles.hero}><Text style={styles.kicker}>CITC · SCHOOL-ARRANGED INTERNSHIPS</Text><Text style={styles.heroTitle}>Review your proposed placement.</Text><Text style={styles.heroText}>Your school can propose a company directly. Your acknowledgement, company acceptance and official deployment are separate steps.</Text></View>
    {!!error&&<Text accessibilityRole="alert" style={{color:colors.error,lineHeight:22}}>{error}</Text>}
    {loading?<ActivityIndicator color={colors.accent}/>:selected?<View style={[styles.card,{backgroundColor:colors.card,borderColor:colors.border}]}><Text style={[styles.badge,{color:colors.accent,backgroundColor:colors.accentMuted}]}>{label(selected)}</Text><Text style={[styles.title,{color:colors.textPrimary}]}>{selected.company_name}</Text><Text style={[styles.position,{color:colors.textSecondary}]}>{selected.position}</Text><Text style={[styles.smallLabel,{color:colors.textTertiary}]}>ARRANGEMENT DETAILS</Text><Text selectable style={[styles.body,{color:colors.textPrimary}]}>{selected.reason}</Text>
      {[['Partnership cleared',selected.partnership_ready],['Student acknowledged',selected.student_decision==='acknowledged'],['Company accepted',selected.application_status==='accepted'],['Official deployment',!!started]].map(([title,passed])=><View style={styles.check} key={String(title)}><Ionicons name={passed?'checkmark-circle':'time-outline'} size={19} color={passed?colors.approved:colors.textTertiary}/><Text style={[styles.body,{color:colors.textSecondary}]}>{String(title)}</Text></View>)}
      {!selected.partnership_ready&&active&&<Text style={[styles.body,{color:colors.warning}]}>The company’s partnership is still under review. This proposal does not authorize clock-in or deployment.</Text>}{!!selected.partnership_notes&&<Text selectable style={[styles.body,{color:colors.textSecondary}]}>Career Center: {selected.partnership_notes}</Text>}
      {active&&!started&&selected.student_decision!=='acknowledged'&&button('Acknowledge proposed placement',()=>Alert.alert('Acknowledge this placement?',`You acknowledge the proposal for ${selected.company_name}. This is not deployment approval.`,[{text:'Cancel',style:'cancel'},{text:'Acknowledge',onPress:()=>void decide('acknowledge')}]),busy||!selected.coordinator_ready)}
      {active&&!started&&selected.application_status!=='accepted'&&<>{!declining?button('Decline proposal',()=>setDeclining(true),busy):<><Text style={[styles.smallLabel,{color:colors.textTertiary}]}>REASON FOR DECLINING</Text><TextInput accessibilityLabel="Reason for declining" value={reason} maxLength={2000} onChangeText={setReason} multiline placeholder="Explain your concern (at least 15 characters)" placeholderTextColor={colors.textTertiary} style={[styles.input,{backgroundColor:colors.inputBackground,borderColor:colors.border,color:colors.textPrimary}]}/>{button('Confirm decline',()=>void decide('decline'),busy||reason.trim().length<15)}{button('Keep proposal',()=>setDeclining(false),busy)}</>}</>}
      {selected.application_status==='accepted'&&active&&!started&&button('View pre-deployment requirements',()=>router.push('/(student)/pre-deployment' as never),busy)}
      <Text style={[styles.smallLabel,{color:colors.textTertiary}]}>DECISION HISTORY</Text>{selected.history?.map(event=><View key={event.id} style={[styles.history,{borderColor:colors.border}]}><Text style={[styles.position,{color:colors.textPrimary}]}>{event.action.replace(/_/g,' ')}</Text><Text style={{color:colors.textSecondary,fontSize:11,lineHeight:19}}>{event.actor_name} · {new Date(event.created_at).toLocaleDateString('en-PH',{timeZone:'Asia/Manila'})}</Text>{typeof event.details.reason==='string'&&<Text style={[styles.body,{color:colors.textSecondary}]}>{event.details.reason}</Text>}{typeof event.details.notes==='string'&&<Text style={[styles.body,{color:colors.textSecondary}]}>{event.details.notes}</Text>}</View>)}
    </View>:!result?.items.length?<View style={[styles.card,{backgroundColor:colors.card,borderColor:colors.border}]}><Text style={[styles.title,{color:colors.textPrimary}]}>No direct placement proposals</Text><Text style={[styles.body,{color:colors.textSecondary}]}>School-arranged proposals will appear here. You can still use the normal application process when no active proposal exists.</Text></View>:<>{result.items.map(p=><TouchableOpacity accessibilityRole="button" disabled={busy} onPress={()=>void open(p.id)} key={p.id} style={[styles.card,{backgroundColor:colors.card,borderColor:colors.border}]}><Text style={[styles.badge,{color:colors.accent,backgroundColor:colors.accentMuted}]}>{label(p)}</Text><Text style={[styles.title,{color:colors.textPrimary}]}>{p.company_name}</Text><Text style={[styles.body,{color:colors.textSecondary}]}>{p.position}</Text><Text style={{color:colors.accent,fontSize:12,fontWeight:'600'}}>Review proposal →</Text></TouchableOpacity>)}<View style={styles.pagination}>{button('Previous',()=>setPage(v=>v-1),page<=1)}<Text style={{color:colors.textSecondary}}>Page {page}</Text>{button('Next',()=>setPage(v=>v+1),page*result.limit>=result.total)}</View></>}
  </ScrollView></View>
}
const styles=StyleSheet.create({screen:{flex:1},header:{flexDirection:'row',alignItems:'center',gap:14,paddingHorizontal:20,paddingVertical:16},heading:{fontSize:19,fontWeight:'700'},content:{padding:20,paddingTop:4,paddingBottom:40,gap:18},hero:{backgroundColor:'#0b0b2f',borderRadius:18,padding:23,borderTopWidth:3,borderTopColor:'#ffc629'},kicker:{color:'#ffc629',fontSize:9,letterSpacing:1.1},heroTitle:{color:'#fff',fontSize:24,fontWeight:'700',marginVertical:14},heroText:{color:'#d4d4e7',fontSize:13,lineHeight:22},card:{padding:20,borderRadius:16,borderWidth:1,gap:13},badge:{fontSize:10,padding:8,borderRadius:5,alignSelf:'flex-start'},title:{fontSize:20,fontWeight:'700'},position:{fontSize:13,fontWeight:'600'},smallLabel:{fontSize:10,letterSpacing:1,marginTop:8,fontWeight:'600'},body:{fontSize:13,lineHeight:22},check:{flexDirection:'row',alignItems:'center',gap:9},button:{padding:14,borderRadius:8,alignItems:'center',marginTop:4},input:{borderWidth:1,borderRadius:8,padding:12,minHeight:95,textAlignVertical:'top'},history:{borderLeftWidth:2,paddingLeft:12,paddingBottom:8,gap:5},pagination:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:12}})
